# Final soak test (P12-09)

- **Date:** 2026-11-30
- **Result:** ✅ passed
- **Duration:** 240 minutes of load, then draining (schedules turned off, in-flight runs finished)
- **Setup:** real API process + 3 worker processes (each WORKER_CONCURRENCY 8, lease 10 s), in-memory MongoDB replica set, Mock provider (no real AI calls); **production builds** (`dist/main.js`, `NODE_ENV=production`)
- **Workload:** 4 schedules every 10 s and 1 slow schedule every 15 s; an inbound webhook every 3 s (every 10th sent twice with the same Idempotency-Key) chained to an event trigger; a retryable failing prompt every 15 s (2 attempts); a 15 s prompt with a 10 s timeout every 30 s; a browser task (headless Chromium reading the local fixture shop) every 30 s; a workflow (transform → prompt → end) every 20 s
- **Faults:** a worker hard-killed (SIGKILL) every 7 minutes and restarted 3 s later (32 kills); worker 0 was never killed and is the memory reference

## Checks

| Check | Result | Detail |
|---|---|---|
| At least 3,000 runs | ✅ | 18792 |
| No lost runs (every accepted webhook and Run now has its run) | ✅ | 0 missing |
| No stuck runs after draining | ✅ | 0 not finished |
| No duplicate runs per idempotency key | ✅ | 0 keys with more than one run |
| Repeated webhooks returned the existing run | ✅ | 471 of 471 |
| One run per schedule slot (runs = firedCount per schedule trigger) | ✅ | 0 triggers differ |
| Every execution recorded as an attempt | ✅ | 0 runs differ |
| Every lost attempt belongs to a killed worker | ✅ | 35 lost attempts, 0 unexplained |
| Worker memory growth after warm-up < 20 % | ✅ | 110 MB → 106 MB (-3.6 %) |
| Browser task runs ran and succeeded (failures only from killed workers) | ✅ | 481 of 481 succeeded, 0 other failures |
| Workflow runs ran and succeeded (failures only from killed workers) | ✅ | 721 of 721 succeeded, 0 other failures |

## Runs

| Status | Count |
|---|---|
| failed | 965 |
| succeeded | 17357 |
| timed_out | 470 |
| **total** | **18792** |

- Runs re-executed after a worker was killed: 35 (each recorded as an extra attempt marked as a recovery)
- Dead-lettered runs (retryable failures out of attempts): 965
- Attempts recorded: 19773

## Injected kills

- 2026-11-30T06:54:00.753Z: soak-w1-g2
- 2026-11-30T07:01:05.926Z: soak-w2-g3
- 2026-11-30T07:08:15.815Z: soak-w1-g4
- 2026-11-30T07:15:30.202Z: soak-w2-g5
- 2026-11-30T07:22:57.619Z: soak-w1-g6
- 2026-11-30T07:30:15.146Z: soak-w2-g7
- 2026-11-30T07:37:30.439Z: soak-w1-g8
- 2026-11-30T07:44:37.715Z: soak-w2-g9
- 2026-11-30T07:51:42.424Z: soak-w1-g10
- 2026-11-30T07:59:00.646Z: soak-w2-g11
- 2026-11-30T08:06:31.068Z: soak-w1-g12
- 2026-11-30T08:14:01.063Z: soak-w2-g13
- 2026-11-30T08:21:10.147Z: soak-w1-g14
- 2026-11-30T08:28:31.036Z: soak-w2-g15
- 2026-11-30T08:36:00.781Z: soak-w1-g16
- 2026-11-30T08:43:16.042Z: soak-w2-g17
- 2026-11-30T08:50:46.099Z: soak-w1-g18
- 2026-11-30T08:58:01.177Z: soak-w2-g19
- 2026-11-30T09:05:20.844Z: soak-w1-g20
- 2026-11-30T09:12:25.662Z: soak-w2-g21
- 2026-11-30T09:19:52.624Z: soak-w1-g22
- 2026-11-30T09:27:00.484Z: soak-w2-g23
- 2026-11-30T09:34:30.689Z: soak-w1-g24
- 2026-11-30T09:42:00.690Z: soak-w2-g25
- 2026-11-30T09:49:30.822Z: soak-w1-g26
- 2026-11-30T09:56:41.041Z: soak-w2-g27
- 2026-11-30T10:04:26.531Z: soak-w1-g28
- 2026-11-30T10:11:33.354Z: soak-w2-g29
- 2026-11-30T10:19:00.332Z: soak-w1-g30
- 2026-11-30T10:26:14.476Z: soak-w2-g31
- 2026-11-30T10:33:30.402Z: soak-w1-g32
- 2026-11-30T10:40:35.823Z: soak-w2-g33

## Worker 0 memory (RSS, MB, sampled each minute)

1:148 · 2:105 · 3:120 · 4:118 · 5:130 · 6:123 · 7:123 · 8:124 · 9:106 · 10:107 · 11:111 · 12:118 · 13:118 · 14:136 · 15:137 · 16:137 · 17:137 · 18:135 · 19:118 · 20:114 · 21:112 · 22:110 · 23:120 · 24:119 · 25:120 · 26:124 · 27:123 · 28:120 · 29:56 · 30:91 · 31:97 · 32:98 · 33:97 · 34:103 · 35:106 · 36:106 · 37:108 · 38:110 · 39:110 · 40:110 · 41:106 · 42:108 · 43:109 · 44:102 · 45:103 · 46:101 · 47:100 · 48:100 · 49:99 · 50:104 · 51:104 · 52:106 · 53:105 · 54:105 · 55:103 · 56:104 · 57:104 · 58:105 · 59:106 · 60:104 · 61:105 · 62:104 · 63:107 · 64:107 · 65:107 · 66:104 · 67:107 · 68:115 · 69:116 · 70:116 · 71:114 · 72:106 · 73:114 · 74:100 · 75:104 · 76:79 · 77:109 · 78:87 · 79:105 · 80:101 · 81:98 · 82:82 · 83:100 · 84:104 · 85:103 · 86:105 · 87:105 · 88:105 · 89:105 · 90:105 · 91:102 · 92:104 · 93:103 · 94:111 · 95:111 · 96:110 · 97:112 · 98:106 · 99:103 · 100:105 · 101:104 · 102:105 · 103:103 · 104:105 · 105:104 · 106:105 · 107:105 · 108:105 · 109:82 · 110:111 · 111:112 · 112:112 · 113:112 · 114:112 · 115:116 · 116:116 · 117:116 · 118:117 · 119:117 · 120:117 · 121:115 · 122:116 · 123:116 · 124:116 · 125:114 · 126:111 · 127:110 · 128:108 · 129:108 · 130:107 · 131:114 · 132:114 · 133:115 · 134:115 · 135:112 · 136:113 · 137:98 · 138:107 · 139:107 · 140:102 · 141:107 · 142:106 · 143:106 · 144:106 · 145:108 · 146:78 · 147:105 · 148:106 · 149:104 · 150:104 · 151:108 · 152:102 · 153:99 · 154:105 · 155:106 · 156:112 · 157:113 · 158:128 · 159:128 · 160:127 · 161:119 · 162:107 · 163:106 · 164:107 · 165:105 · 166:106 · 167:107 · 168:110 · 169:107 · 170:110 · 171:110 · 172:110 · 173:108 · 174:106 · 175:108 · 176:107 · 177:109 · 178:116 · 179:116 · 180:108 · 181:106 · 182:105 · 183:114 · 184:52 · 185:105 · 186:108 · 187:109 · 188:103 · 189:104 · 190:110 · 191:110 · 192:106 · 193:103 · 194:104 · 195:100 · 196:105 · 197:106 · 198:107 · 199:109 · 200:106 · 201:106 · 202:106 · 203:106 · 204:106 · 205:113 · 206:115 · 207:132 · 208:132 · 209:132 · 210:109 · 211:106 · 212:106 · 213:105 · 214:103 · 215:106 · 216:105 · 217:103 · 218:103 · 219:110 · 220:110 · 221:109 · 222:114 · 223:115 · 224:107 · 225:110 · 226:112 · 227:114 · 228:112 · 229:113 · 230:106 · 231:106
