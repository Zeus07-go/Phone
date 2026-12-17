# OYE 1.2.2 web | Completion matrix

The final public build passed 26 automated tests and 11 Chrome checks. Tests used synthetic data, embedded PostgreSQL, intercepted service requests and simulated media. The local column describes the evidence available for each workflow. Live integrations need configured staging services.

| Workflow | Complete and locally verified | Complete implementation awaiting live external-service verification |
|---|---|---|
| Living Summaries and Catch-Up | Topic continuity, edits, source links, ranking, cursor, consent denial, invalid JSON handling and fallback | Model quality, quota, encrypted cross-device analysis |
| Search and messaging | Protected index restore and removal, QR comparison, encrypted two-context delivery, escaping, offline retry, group drafts | Realtime history at scale, actual network interruption and storage recovery |
| Devices and accounts | Session SQL, signed device decisions, revocation, backup encryption | Auth session expiry, login alerts, account deletion and storage cleanup |
| Media and voice | Integrity, resumable upload cancellation, speech settings, consent and format checks | Hosted TUS resume, microphone codecs and provider transcription |
| Calls | Bidirectional audio and video tracks, mute and hangup, group grants and cleanup handler | TURN, multi-party LiveKit, signed events, disconnect recovery and background push |
| Modes, Driving, Park and Latch | Precedence, command confirmation, speech queue, scheduling and recipient rules | Real location permissions, recognition, scheduled delivery, push and reconnect timing |
| Smart Shelf, Finite Rooms and Receipts | Resource deduplication, completion evidence, reminder SQL, Shelf navigation, receipt preview and canvas | Scheduled reminders, synchronized changes and device share targets |
| Public UI | Six viewport checks, phone validation, intercepted Auth request, public credential-name scan | Actual OTP delivery and installed browser behavior |

**Explicit browser limitations.** Background execution, geolocation while suspended, push delivery, speech recognition, codecs, printing and file sharing depend on platform support and permissions. Arrival checks need an active client. Search needs local history and storage. Large initial histories need load testing.

**Explicit security architecture limitations.** Auth session controls cover the current session or all other sessions. Device-key revocation is separate. Group media, token expiry, local key protection and provider disclosure are discussed in [SECURITY.md](SECURITY.md).

**Deferred Android functionality.** The native project is unchanged. No services were provisioned, deployed or tested with live credentials. Local tests cover representative paths and do not certify production readiness.
