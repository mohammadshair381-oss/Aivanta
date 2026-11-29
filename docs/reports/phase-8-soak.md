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
| At least 3,000 runs | ✅ | 4398 |
| No lost runs (every accepted webhook and Run now has its run) | ✅ | 0 missing |
| No stuck runs after draining | ✅ | 0 not finished |
| No duplicate runs per idempotency key | ✅ | 0 keys with more than one run |
| Repeated webhooks returned the existing run | ✅ | 118 of 118 |
| One run per schedule slot (runs = firedCount per schedule trigger) | ✅ | 0 triggers differ |
| Every execution recorded as an attempt | ✅ | 0 runs differ |
| Every lost attempt belongs to a killed worker | ✅ | 8 lost attempts, 0 unexplained |
| Worker memory growth after warm-up < 20 % | ✅ | 119 MB → 85 MB (-28.6 %) |

## Runs

| Status | Count |
|---|---|
| failed | 241 |
| succeeded | 4040 |
| timed_out | 117 |
| **total** | **4398** |

- Runs re-executed after a worker was killed: 8 (each recorded as an extra attempt marked as a recovery)
- Dead-lettered runs (retryable failures out of attempts): 241
- Attempts recorded: 4641

## Injected kills

- 2026-11-29T13:12:33.539Z: soak-w1-g2
- 2026-11-29T13:19:38.742Z: soak-w2-g3
- 2026-11-29T13:27:00.524Z: soak-w1-g4
- 2026-11-29T13:34:05.555Z: soak-w2-g5
- 2026-11-29T13:41:15.845Z: soak-w1-g6
- 2026-11-29T13:48:30.945Z: soak-w2-g7
- 2026-11-29T13:56:00.598Z: soak-w1-g8
- 2026-11-29T14:03:05.790Z: soak-w2-g9

## Worker 0 memory (RSS, MB, sampled each minute)

1:139 · 2:141 · 3:112 · 4:91 · 5:110 · 6:113 · 7:116 · 8:115 · 9:118 · 10:119 · 11:120 · 12:118 · 13:119 · 14:52 · 15:91 · 16:89 · 17:89 · 18:88 · 19:82 · 20:82 · 21:48 · 22:84 · 23:82 · 24:86 · 25:85 · 26:87 · 27:86 · 28:86 · 29:87 · 30:88 · 31:83 · 32:87 · 33:54 · 34:59 · 35:83 · 36:87 · 37:76 · 38:81 · 39:33 · 40:77 · 41:79 · 42:86 · 43:85 · 44:88 · 45:87 · 46:86 · 47:88 · 48:89 · 49:90 · 50:90 · 51:89 · 52:90 · 53:89 · 54:89 · 55:90 · 56:91 · 57:84 · 58:85 · 59:85
