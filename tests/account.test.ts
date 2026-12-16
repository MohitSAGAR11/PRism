import { describe, expect, it } from "vitest";
import { ADMIN_CHECK_TTL_MS, mayManageKey, repoSetFingerprint } from "../src/account/access.js";
import { SecretBox } from "../src/account/crypto.js";
import { AccountService } from "../src/account/service.js";
import { MemoryAccountStore } from "../src/account/store.js";
import { checkPublicUrl, createPublicFetch, isPublicAddress, limitBytes, publicLookup } from "../src/util/public-fetch.js";

const SECRET = "k".repeat(32);
const KEY = "sk-test-0123456789abcdef";
const INPUT = { baseUrl: "https://models.test/v1", apiKey: KEY, model: "a", verifyModel: "b" };

describe("SecretBox", () => {
  const box = new SecretBox(SECRET);

  it("round-trips, and never produces the same text twice", () => {
    const one = box.seal(KEY, "ctx");
    expect(one).not.toContain(KEY);
    expect(box.seal(KEY, "ctx")).not.toBe(one);
    expect(box.open(one, "ctx")).toBe(KEY);
  });

  it("refuses another context, another secret, and altered text", () => {
    const sealed = box.seal(KEY, "ctx");
    expect(box.open(sealed, "other")).toBeNull();
    expect(new SecretBox("z".repeat(32)).open(sealed, "ctx")).toBeNull();
    const [v, iv, tag, body] = sealed.split(".");
    expect(box.open([v, iv, tag, `A${body!.slice(1)}B`].join("."), "ctx")).toBeNull();
    expect(box.open([v, iv, tag!.slice(0, 6), body].join("."), "ctx")).toBeNull();
    expect(box.open("", "ctx")).toBeNull();
  });

  it("needs a long secret", () => {
    expect(() => new SecretBox("short")).toThrow(/32/);
  });
});

describe("AccountService", () => {
  function setup() {
    const store = new MemoryAccountStore();
    return { store, service: new AccountService(store, new SecretBox(SECRET), fetch) };
  }

  it("stores the key encrypted and gives it back for calls", async () => {
    const { store, service } = setup();
    await service.save(1, INPUT, "alice");
    const record = await store.get(1);
    expect(JSON.stringify(record)).not.toContain(KEY);
    expect(record).toMatchObject({ keyHint: "cdef", updatedBy: "alice" });
    expect(await service.models(1)).toMatchObject({ provider: { baseUrl: INPUT.baseUrl, apiKey: KEY }, model: "a", verifyModel: "b" });
  });

  it("does not hint at a short key", async () => {
    const { store, service } = setup();
    await service.save(1, { ...INPUT, apiKey: "short-key" }, "alice");
    expect((await store.get(1))?.keyHint).toBe("");
  });

  it("only hands the saved key to the address it was saved with", async () => {
    const { store, service } = setup();
    await service.save(1, INPUT, "alice");
    expect(await service.savedKeyFor(1, INPUT.baseUrl)).toBe(KEY);
    expect(await service.savedKeyFor(1, "https://evil.test/v1")).toBeNull();
    // Even somebody editing the database cannot point the key elsewhere, or
    // copy it into their own account.
    await store.save({ ...(await store.get(1))!, baseUrl: "https://evil.test/v1" });
    expect(await service.models(1)).toBeNull();
    await service.save(1, INPUT, "alice");
    await store.save({ ...(await store.get(1))!, installationId: 2 });
    expect(await service.models(2)).toBeNull();
  });

  it("forgets on delete", async () => {
    const { service } = setup();
    await service.save(1, INPUT, "alice");
    await service.delete(1);
    expect(await service.models(1)).toBeNull();
  });
});

describe("mayManageKey", () => {
  const claim = { adminOf: { "1": repoSetFingerprint([3, 2, 1]) }, signedInAt: 0 };

  it("needs admin access to every repository in the installation, confirmed recently", () => {
    expect(mayManageKey(claim, 1, [1, 2, 3], 1_000)).toBe(true);
    expect(mayManageKey(claim, 1, [1, 2, 3, 4], 1_000)).toBe(false); // one they do not administer
    expect(mayManageKey(claim, 2, [1, 2, 3], 1_000)).toBe(false);
    expect(mayManageKey(claim, 1, [1, 2, 3], ADMIN_CHECK_TTL_MS + 1)).toBe(false);
    expect(mayManageKey({ adminOf: { "1": repoSetFingerprint([]) }, signedInAt: 0 }, 1, [], 0)).toBe(false);
  });
});

describe("public-only fetch", () => {
  it.each([
    "127.0.0.1", "10.1.2.3", "172.16.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1",
    "::1", "::", "fe80::1", "fd00::1", "::ffff:127.0.0.1", "::ffff:8.8.8.8", "64:ff9b::7f00:1", "2002:7f00:1::", "2001:db8::1", "nonsense",
  ])("treats %s as private", (address) => {
    expect(isPublicAddress(address)).toBe(false);
  });

  it.each(["8.8.8.8", "172.32.0.1", "2606:4700::1111"])("treats %s as public", (address) => {
    expect(isPublicAddress(address)).toBe(true);
  });

  it.each([
    "http://example.com/", "file:///etc/passwd", "https://127.0.0.1/", "https://[::1]/", "https://[::ffff:10.0.0.1]/",
    "https://2130706433/", "https://0x7f.1/", "https://169.254.169.254/latest/meta-data",
  ])("refuses %s before connecting", (url) => {
    expect(() => checkPublicUrl(url)).toThrow();
  });

  const resolving = (...addresses: string[]) =>
    publicLookup((_host, _opts, cb) => cb(null, addresses.map((address) => ({ address, family: address.includes(":") ? 6 : 4 }))));

  it("checks what a name resolves to, and refuses a mixed answer", () => {
    const answer = (lookup: ReturnType<typeof resolving>) => {
      let result: unknown;
      lookup("host.test", { all: true }, (err, found) => (result = err ?? found));
      return result;
    };
    expect(answer(resolving("8.8.8.8"))).toEqual([{ address: "8.8.8.8", family: 4 }]);
    expect(answer(resolving("10.0.0.5"))).toBeInstanceOf(Error);
    expect(answer(resolving("8.8.8.8", "10.0.0.5"))).toBeInstanceOf(Error);
    expect(answer(resolving())).toBeInstanceOf(Error);
  });

  it("applies the lookup to a real connection: localhost is refused", async () => {
    const error = await createPublicFetch()("https://localhost:8443/v1/models").then(() => null, (e: Error) => e);
    expect(String(error?.cause ?? error)).toContain("not a public address");
  });

  it("cuts off a response that is too large", async () => {
    const body = new Response("x".repeat(100)).body as ReadableStream<Uint8Array>;
    await expect(new Response(limitBytes(body, 10)).text()).rejects.toThrow(/too large/);
  });
});
