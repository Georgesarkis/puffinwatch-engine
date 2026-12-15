import { describe, expect, it } from "vitest";
import { approveUrl } from "../src/application/device-login.js";
import { clean } from "../src/application/update-notice.js";

describe("login link", () => {
  it("builds the approve URL on the computer, not from the server's answer", () => {
    expect(approveUrl("https://pw.example", "ABCD-EFGH")).toBe("https://pw.example/cli?code=ABCD-EFGH");
    expect(approveUrl("https://pw.example", "A&calc")).toBe("https://pw.example/cli?code=A%26calc");
  });
  it("strips terminal escape codes from server text", () => {
    expect(clean("ABCD-EFGH\u001b[2J\u0007")).toBe("ABCD-EFGH[2J");
  });
});
