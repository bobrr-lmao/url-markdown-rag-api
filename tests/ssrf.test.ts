import { describe, expect, it } from "vitest";
import { validatePublicUrl } from "../src/lib/ssrf";
import { ApiError } from "../src/lib/errors";

function expectBlocked(url: string, expectedCode = "SSRF_BLOCKED") {
  try {
    validatePublicUrl(url);
    throw new Error(`Expected URL to be blocked: ${url}`);
  } catch (err) {
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).status).toBe(400);
    expect((err as ApiError).code).toBe(expectedCode);
  }
}

describe("validatePublicUrl (SSRF protection)", () => {
  it("allows valid public http and https URLs", () => {
    expect(validatePublicUrl("https://example.com").hostname).toBe("example.com");
    expect(validatePublicUrl("https://docs.cloudflare.com/workers/").pathname).toBe("/workers/");
    expect(validatePublicUrl("http://93.184.216.34/page").hostname).toBe("93.184.216.34");
    expect(validatePublicUrl("https://1.1.1.1/cdn-cgi/trace").hostname).toBe("1.1.1.1");
    expect(validatePublicUrl("https://[2606:2800:220:1:248:1893:25c8:1946]/").protocol).toBe("https:");
  });

  it("rejects non-http(s) schemes", () => {
    expectBlocked("file:///etc/passwd");
    expectBlocked("ftp://example.com/file.txt");
    expectBlocked("gopher://127.0.0.1:6379/_INFO");
    expectBlocked("javascript:alert(1)");
    expectBlocked("data:text/html,<h1>hi</h1>");
  });

  it("rejects malformed URLs and empty input", () => {
    expectBlocked("", "INVALID_URL");
    expectBlocked("not-a-url", "INVALID_URL");
    expectBlocked("http://", "INVALID_URL");
  });

  it("rejects URLs with embedded credentials", () => {
    expectBlocked("https://user:pass@example.com/");
    expectBlocked("https://admin@example.com/");
  });

  it("rejects localhost, .local, .internal, metadata, and single-label hostnames", () => {
    expectBlocked("http://localhost/");
    expectBlocked("http://LOCALHOST./");
    expectBlocked("http://api.localhost/");
    expectBlocked("http://printer.local/");
    expectBlocked("http://service.internal/");
    expectBlocked("http://metadata.google.internal/computeMetadata/v1/");
    expectBlocked("http://metadata/");
    expectBlocked("http://instance-data/");
    expectBlocked("http://intranet/dashboard");
    expectBlocked("http://redis:6379/");
  });

  it("rejects all blocked IPv4 CIDR ranges", () => {
    // 0.0.0.0/8
    expectBlocked("http://0.0.0.0/");
    expectBlocked("http://0.1.2.3/");
    // 10.0.0.0/8
    expectBlocked("http://10.0.0.1/");
    expectBlocked("http://10.255.255.254/");
    // 100.64.0.0/10 (CGNAT)
    expectBlocked("http://100.64.0.1/");
    expectBlocked("http://100.127.255.255/");
    // 127.0.0.0/8 (loopback)
    expectBlocked("http://127.0.0.1/");
    expectBlocked("http://127.0.0.2:8080/");
    expectBlocked("http://127.255.255.254/");
    // 169.254.0.0/16 (link-local & cloud metadata)
    expectBlocked("http://169.254.169.254/latest/meta-data/");
    expectBlocked("http://169.254.0.1/");
    // 172.16.0.0/12
    expectBlocked("http://172.16.0.1/");
    expectBlocked("http://172.24.10.5/");
    expectBlocked("http://172.31.255.254/");
    // 192.168.0.0/16
    expectBlocked("http://192.168.0.1/");
    expectBlocked("http://192.168.1.100/");
    // 224.0.0.0/4 (multicast)
    expectBlocked("http://224.0.0.1/");
    // 240.0.0.0/4 (reserved)
    expectBlocked("http://240.0.0.1/");
    expectBlocked("http://255.255.255.255/");
  });

  it("allows boundary IPv4 addresses just outside private ranges", () => {
    expect(validatePublicUrl("http://100.63.255.254/").hostname).toBe("100.63.255.254");
    expect(validatePublicUrl("http://100.128.0.1/").hostname).toBe("100.128.0.1");
    expect(validatePublicUrl("http://172.15.255.254/").hostname).toBe("172.15.255.254");
    expect(validatePublicUrl("http://172.32.0.1/").hostname).toBe("172.32.0.1");
  });

  it("rejects integer, hex, octal, and shorthand IPv4 encodings", () => {
    expectBlocked("http://2130706433/"); // 127.0.0.1 decimal
    expectBlocked("http://0x7f000001/"); // 127.0.0.1 hex
    expectBlocked("http://0177.0.0.1/"); // 127.0.0.1 octal
    expectBlocked("http://0x7f.0.0.1/"); // mixed hex
    expectBlocked("http://127.1/"); // shorthand
    expectBlocked("http://10.1/"); // shorthand
    expectBlocked("http://169.254.43518/"); // metadata shorthand
    expectBlocked("http://017700000001/"); // single octal
  });

  it("rejects loopback, unspecified, ULA, link-local, multicast, and IPv4-mapped IPv6", () => {
    expectBlocked("http://[::1]/");
    expectBlocked("http://[::]/");
    expectBlocked("http://[0:0:0:0:0:0:0:1]/");
    expectBlocked("http://[fc00::1]/");
    expectBlocked("http://[fd12:3456:789a::1]/");
    expectBlocked("http://[fe80::1]/");
    expectBlocked("http://[febf::1]/");
    expectBlocked("http://[ff02::1]/");
    expectBlocked("http://[::ffff:127.0.0.1]/");
    expectBlocked("http://[::ffff:7f00:1]/");
    expectBlocked("http://[::ffff:169.254.169.254]/");
    expectBlocked("http://[::ffff:93.184.216.34]/");
    expectBlocked("http://[::127.0.0.1]/");
    expectBlocked("http://[fe80::1%25eth0]/");
    // Transition / tunneling / deprecated IPv6 ranges
    expectBlocked("http://[64:ff9b::169.254.169.254]/");
    expectBlocked("http://[64:ff9b:1::1]/");
    expectBlocked("http://[::ffff:0:127.0.0.1]/");
    expectBlocked("http://[2002:7f00:0001::]/");
    expectBlocked("http://[2001:0000:4136:e378:8000:63bf:3fff:fdd2]/");
    expectBlocked("http://[fec0::1]/");
  });

  it("rejects control characters and backslash authority tricks", () => {
    expectBlocked("http://example.com\t.internal/");
    expectBlocked("http://example.com\r\nX-Injected: 1");
    expectBlocked("http://example.com\\@127.0.0.1/");
    expectBlocked("http://127.0.0.1\\@example.com/");
  });
});
