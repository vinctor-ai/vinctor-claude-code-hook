import { describe, it } from "node:test";
import { strict as assert } from "node:assert";
import { parseAndClassifyUrl } from "../src/url.js";
import { ParseUnsafeError } from "../src/errors.js";

describe("parseAndClassifyUrl — host classification", () => {
  it("classifies localhost as internal", () => {
    assert.deepEqual(
      parseAndClassifyUrl("http://localhost:8080/health"),
      { host: "localhost", scope: "internal", literal: false },
    );
  });
  it("classifies 127.0.0.1 / 127.x.x.x as internal", () => {
    assert.equal(parseAndClassifyUrl("http://127.0.0.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://127.5.6.7/x").scope, "internal");
  });
  it("classifies RFC1918 private as internal", () => {
    assert.equal(parseAndClassifyUrl("http://10.0.0.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://172.16.0.5/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://172.31.255.1/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://192.168.1.1/x").scope, "internal");
  });
  it("classifies 169.254.x.x link-local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://169.254.0.1/x").scope, "internal");
  });
  it("classifies ::1 IPv6 loopback as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[::1]/x").scope, "internal");
  });
  it("classifies fc00::/7 IPv6 ULA as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[fc00::1]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[fd12:3456::1]/x").scope, "internal");
  });
  it("classifies fe80::/10 IPv6 link-local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[fe80::1]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[feb0::1]/x").scope, "internal");
  });
  it("classifies *.local as internal", () => {
    assert.equal(parseAndClassifyUrl("http://printer.local/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://my-mac.LOCAL/x").scope, "internal");
  });
  it("classifies the reserved *.internal TLD as internal", () => {
    assert.equal(parseAndClassifyUrl("http://orders-api.internal/status").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://db.svc.INTERNAL/x").scope, "internal");
  });
  it("classifies public hosts as external", () => {
    assert.equal(parseAndClassifyUrl("https://api.example.com/v1").scope, "external");
    assert.equal(parseAndClassifyUrl("https://8.8.8.8/").scope, "external");
    assert.equal(parseAndClassifyUrl("https://[2001:db8::1]/").scope, "external");
  });

  it("lowercases the host", () => {
    assert.equal(parseAndClassifyUrl("https://API.Example.COM/x").host, "api.example.com");
  });

  it("strips userinfo, query, and fragment from the host result", () => {
    const r = parseAndClassifyUrl("https://user:pass@api.example.com/v1?token=abc#section");
    assert.equal(r.host, "api.example.com");
    assert.equal(r.scope, "external");
    // No leakage of userinfo / query / fragment
    assert.doesNotMatch(JSON.stringify(r), /token/);
    assert.doesNotMatch(JSON.stringify(r), /pass/);
    assert.doesNotMatch(JSON.stringify(r), /section/);
  });

  it("throws ParseUnsafeError on unparseable URL", () => {
    assert.throws(() => parseAndClassifyUrl("not a url"), ParseUnsafeError);
  });
  it("throws ParseUnsafeError on URL with embedded null byte", () => {
    assert.throws(() => parseAndClassifyUrl("http://example\0.com/"), ParseUnsafeError);
  });
  it("throws ParseUnsafeError on missing host", () => {
    // file:// scheme; URL parses but hostname is empty.
    assert.throws(() => parseAndClassifyUrl("file:///etc/passwd"), ParseUnsafeError);
  });
});

// PKA-101: internal hosts must not classify as net/external. The WHATWG URL
// parser rewrites an embedded IPv4 into the compressed hex form
// (`::ffff:169.254.169.254` -> `::ffff:a9fe:a9fe`), so a check that only looks
// for the dotted spelling misses every mapped/compat address. A grant scoped to
// external network access must never reach loopback, RFC1918, or the cloud
// metadata endpoint.
describe("parseAndClassifyUrl — embedded-IPv4 IPv6 forms are internal (PKA-101)", () => {
  it("classifies IPv4-mapped IPv6 metadata as internal, in every spelling", () => {
    for (const host of [
      "[::ffff:169.254.169.254]",
      "[::ffff:a9fe:a9fe]",
      "[0:0:0:0:0:ffff:169.254.169.254]",
    ]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/latest/meta-data/`).scope, "internal", host);
    }
  });
  it("classifies IPv4-mapped IPv6 loopback and RFC1918 as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[::ffff:127.0.0.1]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[::ffff:10.0.0.5]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[::ffff:192.168.1.1]/x").scope, "internal");
  });
  it("classifies deprecated IPv4-compatible IPv6 as internal", () => {
    assert.equal(parseAndClassifyUrl("http://[::169.254.169.254]/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://[::127.0.0.1]/x").scope, "internal");
  });
  it("keeps a genuine external IPv6 external", () => {
    assert.equal(parseAndClassifyUrl("http://[2606:4700:4700::1111]/x").scope, "external");
  });
  it("regression: alternate IPv4 encodings and bare IPv6 loopback stay internal", () => {
    for (const host of ["2130706433", "0x7f000001", "0177.0.0.1", "2852039166", "[::1]", "[0:0:0:0:0:0:0:1]"]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/x`).scope, "internal", host);
    }
  });
});

// PKA-114: wildcard/unspecified bind addresses and multicast are not valid
// external destinations. A `send:net/external/*` grant must not reach a service
// on 0.0.0.0 / :: or a multicast group. Follow-up to PKA-101.
describe("parseAndClassifyUrl — unspecified, reserved, and multicast are internal (PKA-114)", () => {
  it("classifies the unspecified/wildcard addresses as internal", () => {
    for (const host of ["0.0.0.0", "[::]", "[0000:0000:0000:0000:0000:0000:0000:0000]", "[::ffff:0.0.0.0]"]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/`).scope, "internal", host);
    }
  });
  it("classifies 0.0.0.0/8 and the limited broadcast as internal", () => {
    assert.equal(parseAndClassifyUrl("http://0.1.2.3/x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://255.255.255.255/x").scope, "internal");
  });
  it("classifies IPv4 multicast (224.0.0.0/4) as internal", () => {
    for (const host of ["224.0.0.1", "239.255.255.250", "232.1.2.3"]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/`).scope, "internal", host);
    }
  });
  it("classifies IPv6 multicast (ff00::/8) as internal", () => {
    for (const host of ["[ff02::1]", "[ff02::fb]", "[ff00::]"]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/`).scope, "internal", host);
    }
  });
  it("keeps genuine external unicast external (no over-broad match)", () => {
    assert.equal(parseAndClassifyUrl("http://224.0.0.1.example.com/").scope, "external"); // hostname, not IP
    assert.equal(parseAndClassifyUrl("http://[2606:4700:4700::1111]/").scope, "external");
    assert.equal(parseAndClassifyUrl("http://1.2.3.4/").scope, "external");
  });
  it("fails closed on a zone-id IPv6 host (parser rejects it, never classified external)", () => {
    assert.throws(() => parseAndClassifyUrl("http://[fe80::1%eth0]/"), ParseUnsafeError);
  });
});

// PKA-114 (review follow-up): a trailing DNS root dot must not defeat the
// reserved-name checks. `localhost.` is the same destination as `localhost`;
// classifying the absolute spelling as external hands out `send:net/external/*`
// for a name that resolves internally. The host is canonicalised so both
// spellings produce the SAME resource string (one grant, one destination).
describe("parseAndClassifyUrl — trailing-dot FQDN spellings canonicalise (PKA-114)", () => {
  it("treats absolute spellings of reserved internal names as internal", () => {
    for (const host of ["localhost.", "printer.local.", "service.internal.", "LOCALHOST."]) {
      assert.equal(parseAndClassifyUrl(`http://${host}/`).scope, "internal", host);
    }
  });
  it("canonicalises the trailing dot out of the returned host", () => {
    assert.deepEqual(parseAndClassifyUrl("http://localhost./x"), {
      host: "localhost",
      scope: "internal",
      literal: false,
    });
    assert.deepEqual(parseAndClassifyUrl("http://example.com./x"), {
      host: "example.com",
      scope: "external",
      literal: false,
    });
  });
  it("is not defeated by repeated trailing dots", () => {
    assert.equal(parseAndClassifyUrl("http://localhost../x").scope, "internal");
    assert.equal(parseAndClassifyUrl("http://printer.local../x").scope, "internal");
  });
  it("fails closed on a host that is only dots", () => {
    assert.throws(() => parseAndClassifyUrl("http://./x"), ParseUnsafeError);
  });
  it("keeps a genuine external FQDN external", () => {
    assert.equal(parseAndClassifyUrl("http://example.com./x").scope, "external");
    assert.equal(parseAndClassifyUrl("http://sub.example.com./x").scope, "external");
  });
});
