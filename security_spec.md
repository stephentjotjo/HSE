# Security Specification — THOR_ISO ESH Compliance Firestore Rules

## 1. Data Invariants
1. **Identity Integrity**: Every user-created compliance log (`activities`, `workHours`, `incidents`, `capas`, `sheRecords`, `allocations`, `tasks`) must bind `authorId == request.auth.uid` on creation and keep `authorId` immutable on update.
2. **Email Verification Mandate**: Unverified accounts (`request.auth.token.email_verified != true`) are denied all writes and privileged reads.
3. **Master Gate Relational Sync**: All project subcollections (`members`, `activities`, `workHours`, `incidents`, `capas`, `sheRecords`, `allocations`, `tasks`) require the parent `/projects/{projectId}` document to exist and the caller to be either a verified admin or an active project member/owner.
4. **PII Isolation**: User and managed account email addresses are isolated in `/private/info` and `/private/contact` subcollections, strictly restricted to `isOwner()` or `isAdmin()`.
5. **Anti-Update-Gap & Anti-Ghost-Field**: Every create and update invokes a standalone `isValid<Entity>()` validator enforcing exact key allowlists (`hasAll` + `hasOnly`), string length bounds, ID regexes (`^[a-zA-Z0-9_\-]+$`), and server timestamps (`request.time`).
6. **Terminal State Locking**: Closed incidents/CAPAs (`status == 'CLOSED'`) and completed workflow tasks (`status == 'COMPLETED'`) cannot be reopened or mutated by non-admin accounts.
7. **Self-Assigned Role Prevention**: Non-admin users creating a `/users/{uid}` profile can only register with `role == 'CONTRACTOR'` and `status == 'ACTIVE'`, and cannot escalate `role`, `status`, or `companyId` on update.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Privilege Escalation on Profile Create**: Contractor sends `{ uid, displayName: "Rogue", role: "MASTER", status: "ACTIVE" }` -> Expect `PERMISSION_DENIED`.
2. **Shadow / Ghost Field Injection**: User sends valid activity payload plus `{ isApprovedBypass: true }` -> Expect `PERMISSION_DENIED` (`hasOnly` rejection).
3. **Client Timestamp Forgery**: User sends `createdAt: Timestamp(2020-01-01)` instead of `serverTimestamp()` -> Expect `PERMISSION_DENIED` (`request.time` check).
4. **Author Spoofing**: User A creates a `WorkHoursLog` with `authorId: "user_B"` -> Expect `PERMISSION_DENIED`.
5. **Cross-Tenant Orphan Write**: User writes activity under `/projects/nonexistent_proj/activities/act_1` -> Expect `PERMISSION_DENIED` (`exists()` Master Gate fails).
6. **Unverified Email Spoofing**: Attacker with `email: "stephentjotjo@gmail.com"` and `email_verified: false` tries admin action -> Expect `PERMISSION_DENIED`.
7. **ID Poisoning (Resource Exhaustion)**: Attacker targets `/projects/aaa...(2KB)/incidents/inc_1` -> Expect `PERMISSION_DENIED` (`isValidId` size <= 128 check).
8. **PII Blanket Read**: Non-admin user attempts `get(/users/other_uid/private/info)` -> Expect `PERMISSION_DENIED`.
9. **Unbounded Allocation Array**: Attacker sends `templateIds` with 301 items or non-string element -> Expect `PERMISSION_DENIED`.
10. **Terminal State Re-opening**: Non-admin tries to change `incidents/{id}` from `status: "CLOSED"` back to `"OPEN"` -> Expect `PERMISSION_DENIED`.
11. **Value Poisoning on Allowed Update Field**: User updates `capas/{id}` `title` with a 5000-char string -> Expect `PERMISSION_DENIED` (`isValidCapa` size bound <= 240).
12. **Blanket Collection Scraping**: Non-admin calls `list` on `/managedAccounts` or `/users` -> Expect `PERMISSION_DENIED`.
