import { describe, expect, it } from "vitest";
import { nextTag } from "../../scripts/next-version.mjs";

describe("next release tag", () => {
  it("is package.json's own version when its line has no tag yet", () => {
    expect(nextTag("0.1.0", [])).toBe("v0.1.0");
    expect(nextTag("0.2.3", ["v0.1.0", "v0.1.7", "v1.0.0"])).toBe("v0.2.3");
  });

  it("is one patch above the highest tag of the same major.minor", () => {
    expect(nextTag("0.1.0", ["v0.1.0"])).toBe("v0.1.1");
    expect(nextTag("0.1.0", ["v0.1.2", "v0.1.10", "v0.1.9"])).toBe("v0.1.11");
  });

  it("never goes below the patch package.json names", () => {
    expect(nextTag("0.1.5", ["v0.1.2"])).toBe("v0.1.5");
  });

  it("ignores tags that are not plain versions of the line", () => {
    expect(
      nextTag("0.1.0", ["v0.1.3-rc1", "v0.10.4", "release", "0.1.9"]),
    ).toBe("v0.1.0");
  });

  it("refuses a package.json version that is not X.Y.Z", () => {
    expect(() => nextTag("0.1", [])).toThrow(/X\.Y\.Z/);
  });
});
