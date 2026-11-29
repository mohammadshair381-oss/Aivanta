# Phase 8 soak test

- **Date:** 2026-11-29
- **Result:** ✅ passed
- **Duration:** 60 minutes of load, then draining (schedules turned off, in-flight runs finished)
- **Setup:** real API process + 3 worker processes (each WORKER_CONCURRENCY 8, lease 10 s), in-memory MongoDB replica set, Mock provider (no real AI calls)
- **Workload:** 4 schedules every 10 s and 1 slow schedule every 15 s; an inbound webhook every 3 s (every 10th sent twice with the same Idempotency-Key) chained to an event trigger; a retryable failing prompt every 15 s (2 attempts); a 15 s prompt with a 10 s timeout every 30 s
- **Faults:** a worker hard-killed (SIGKILL) every 7 minutes and restarted 3 s later (8 kills); worker 0 was never killed and is the memory reference

## Checks

| Check | Result | Detail |
|---|---|---|
| At least 3,000 runs | ✅ | 4416 |
| No lost runs (every accepted webhook and Run now has its run) | ✅ | 0 missing |
| No stuck runs after draining | ✅ | 0 not finished |
| No duplicate runs per idempotency key | ✅ | 0 keys with more than one run |
| Repeated webhooks returned the existing run | ✅ | 118 of 118 |
| One run per schedule slot (runs = firedCount per schedule trigger) | ✅ | 0 triggers differ |
| Every execution recorded as an attempt | ✅ | 0 runs differ |
| Every lost attempt belongs to a killed worker | ✅ | 0 lost attempts, 0 unexplained |
| Worker memory growth after warm-up < 20 % | ✅ | 92 MB → 94 MB (2.2 %) |

## Runs

| Status | Count |
|---|---|
| failed | 239 |
| succeeded | 4057 |
| timed_out | 120 |
| **total** | **4416** |

- Runs re-executed after a worker was killed: 0 (each recorded as an extra attempt marked as a recovery)
- Dead-lettered runs (retryable failures out of attempts): 239
- Attempts recorded: 4655

## Injected kills

- 2026-11-29T10:28:58.303Z: soak-w1-g2
- 2026-11-29T10:36:04.572Z: soak-w2-g3
- 2026-11-29T10:43:14.519Z: soak-w1-g4
- 2026-11-29T10:50:19.582Z: soak-w2-g5
- 2026-11-29T10:57:24.532Z: soak-w1-g6
- 2026-11-29T11:04:29.560Z: soak-w2-g7
- 2026-11-29T11:11:42.185Z: soak-w1-g8
- 2026-11-29T11:18:55.651Z: soak-w2-g9

## Worker 0 memory (RSS, MB, sampled each minute)

1:145 · 2:130 · 3:125 · 4:108 · 5:107 · 6:86 · 7:88 · 8:90 · 9:91 · 10:92 · 11:87 · 12:86 · 13:89 · 14:89 · 15:90 · 16:90 · 17:90 · 18:90 · 19:90 · 20:89 · 21:90 · 22:90 · 23:90 · 24:91 · 25:96 · 26:99 · 27:116 · 28:118 · 29:119 · 30:111 · 31:94 · 32:93 · 33:92 · 34:92 · 35:92 · 36:99 · 37:102 · 38:101 · 39:102 · 40:94 · 41:93 · 42:92 · 43:93 · 44:93 · 45:93 · 46:92 · 47:92 · 48:92 · 49:92 · 50:93 · 51:94 · 52:103 · 53:103 · 54:97 · 55:91 · 56:93 · 57:94 · 58:93 · 59:94
