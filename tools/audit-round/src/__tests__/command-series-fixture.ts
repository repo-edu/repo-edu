import { testSettings } from "./configured-runner.js"
import { auditFixture, fixtureFinding } from "./round-fixture.js"

export const singleAuditorSettings = {
  ...testSettings,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[0]],
  },
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

export const splitAuditorSettings = {
  ...testSettings,
  planningAudit: {
    ...testSettings.planningAudit,
    auditors: [testSettings.planningAudit.auditors[1]],
  },
  implementationAudit: {
    ...testSettings.implementationAudit,
    auditors: [testSettings.implementationAudit.auditors[0]],
  },
}

export function planningDeferralReport(clean: boolean) {
  return auditFixture(
    clean
      ? []
      : [
          {
            ...fixtureFinding,
            title: "Apply the deferred decision",
            location: {
              kind: "planning",
              field: "missing",
              section: "decisions",
            },
            evidence:
              "Apply the correction admitted by the implementation audit.",
          },
        ],
  )
}
