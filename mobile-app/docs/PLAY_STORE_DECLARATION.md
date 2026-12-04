# Google Play `READ_CALL_LOG` Permissions Declaration & Privacy Notes

## 1. Permissions Declaration Form Notes (Enterprise CRM Exception)
- **Permission:** `android.permission.READ_CALL_LOG`
- **Core Functionality Category:** Enterprise / Business CRM & Workforce Call Attribution (Corporate Login Required)
- **Why this permission is required:**
  - Eazzio Telecaller is a B2B enterprise CRM application accessible **only** to employees provisioned by a registered company administrator (corporate Company Registration Code + registered employee mobile number required; no public self-signup).
  - Telecallers place and receive sales/support calls to company-allotted leads via their SIM card. `READ_CALL_LOG` is used strictly to measure call duration and outcome (connected vs. not connected / missed) for **company lead/customer phone numbers only** during the employee's active shift/Punch-In window.
- **Privacy & Data Minimization:**
  - All phone numbers are normalized and matched **on-device** against the company's lead list.
  - Personal/non-company calls are **never** stored, queued, or transmitted to Eazzio servers.
  - Users are shown an explicit pre-permission disclosure screen and must record consent before any call log reading occurs.

## 2. Privacy Policy Section (To Include in Public Privacy Policy)
> **Call Log & App Usage Data (Enterprise Telecaller Accounts Only)**
> When signed into an enterprise telecaller account and after you provide explicit consent, Eazzio Telecaller accesses your device call log (`READ_CALL_LOG`) and app usage statistics (`PACKAGE_USAGE_STATS`) solely between Punch In and Punch Out (or your company's configured shift hours):
> - **Call Log:** Phone numbers are matched locally on your device against your company's allotted lead/customer database. Only calls to/from company leads (number, direction, start time, duration) are synced to your employer's Eazzio workspace. Personal calls are discarded on-device and never uploaded.
> - **App Usage:** Only foreground intervals of Eazzio Telecaller and work apps explicitly allow-listed by your company administrator (e.g., Dialer, WhatsApp Business) are recorded. Usage of any other app is never read or uploaded.
> - **Revoking Access:** You may revoke these permissions at any time in Android Settings. The app will continue functioning, though your employer's dashboard will mark your activity data as incomplete.

## 3. Distribution Alternatives (If Google Play Rejects `READ_CALL_LOG`)
Because Google Play's `READ_CALL_LOG` review is strict and approval is not guaranteed:
1. **Isolated Module:** All `READ_CALL_LOG` logic is isolated in `mobile-app/lib/services/call_sync/` (`call_sync_module.dart` + `phone_normalizer.dart`), so it can be removed from a Play Store build without breaking the rest of the app.
2. **Alternative A — Private / Managed Distribution:** Distribute the full-featured APK via **Managed Google Play (Android Enterprise)** or direct enterprise MDM / signed APK download from the company admin portal.
3. **Alternative B — Cloud Telephony Integration:** Replace SIM call-log reading with a cloud telephony provider (e.g., Exotel, Knowlarity, Twilio, Ozonetel) via click-to-call APIs and server-side webhook CDRs (`POST /api/sync/batch`), which requires zero `READ_CALL_LOG` permission on Play Store builds.
