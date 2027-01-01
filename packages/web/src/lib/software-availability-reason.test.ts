import { describe, expect, test } from "vitest";
import {
  softwareAvailabilityReason,
  softwareAvailabilityReasons,
} from "./software-availability-reason";

const translate = (key: string) => key;

describe("softwareAvailabilityReason", () => {
  test.each([
    [
      "offline site material closure has not been verified",
      "software.availabilityReason.offlineMaterialClosure",
    ],
    ["offline site telemetry is stale or invalid", "software.availabilityReason.offlineTelemetry"],
    ["asset use permission denied", "software.availabilityReason.usePermission"],
    ["blocked by provider deny list", "software.availabilityReason.providerDenyList"],
    ["principal lacks install permission", "software.availabilityReason.installPermission"],
    [
      "provider policy only allows preinstalled software",
      "software.availabilityReason.preinstalledOnly",
    ],
  ])("maps a recognized availability reason", (reason, expected) => {
    expect(softwareAvailabilityReason(reason, translate)).toBe(expected);
  });

  test("distinguishes lifecycle, license and runtime reasons", () => {
    expect(
      softwareAvailabilityReason("asset lifecycle 'retired' blocks scheduling", translate),
    ).toBe("software.availabilityReason.lifecycle");
    expect(
      softwareAvailabilityReasons(
        [
          "LICENSE_UNKNOWN_AUTO_INSTALL_DENIED: internal detail",
          "LICENSE_ACCEPTANCE_REQUIRED: internal detail",
          "LICENSE_PROVIDER_ENTITLEMENT_REQUIRED: internal detail",
          "LICENSE_CONSUMER_ENTITLEMENT_REQUIRED: internal detail",
          "LICENSE_CONSUMER_ENTITLEMENT_REQUIRED",
          "LICENSE_POLICY_REQUIRED",
          "LICENSE_OTHER: internal detail",
        ],
        translate,
      ),
    ).toEqual([
      "software.availabilityReason.licenseAutoInstall",
      "software.availabilityReason.licenseAcceptance",
      "software.availabilityReason.licenseProvider",
      "software.availabilityReason.licenseConsumer",
      "software.availabilityReason.licensePolicy",
      "software.availabilityReason.license",
    ]);
    expect(softwareAvailabilityReason("RUNTIME_PROFILE_BLOCKED: internal detail", translate)).toBe(
      "software.availabilityReason.runtime",
    );
  });

  test("does not expose an unknown backend reason", () => {
    expect(softwareAvailabilityReason("scheduler stderr: secret diagnostic", translate)).toBe(
      "software.availabilityReason.generic",
    );
  });
});
