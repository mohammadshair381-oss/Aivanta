# Final soak test (P12-09)

- **Date:** 2026-12-08
- **Result:** ❌ failed
- **Duration:** 240 minutes of load, then draining (schedules turned off, in-flight runs finished)
- **Setup:** real API process + 3 worker processes (each WORKER_CONCURRENCY 8, lease 10 s), in-memory MongoDB replica set, Mock provider (no real AI calls); **production builds** (`dist/main.js`, `NODE_ENV=production`)
- **Workload:** 4 schedules every 10 s and 1 slow schedule every 15 s; an inbound webhook every 3 s (every 10th sent twice with the same Idempotency-Key) chained to an event trigger; a retryable failing prompt every 15 s (2 attempts); a 15 s prompt with a 10 s timeout every 30 s; a browser task (headless Chromium reading the local fixture shop) every 30 s; a workflow (transform → prompt → end) every 20 s
- **Faults:** a worker hard-killed (SIGKILL) every 7 minutes and restarted 3 s later (33 kills); worker 0 was never killed and is the memory reference

## Checks

| Check | Result | Detail |
|---|---|---|
| At least 3,000 runs | ✅ | 18811 |
| No lost runs (every accepted webhook and Run now has its run) | ✅ | 0 missing |
| No stuck runs after draining | ✅ | 0 not finished |
| No duplicate runs per idempotency key | ✅ | 0 keys with more than one run |
| Repeated webhooks returned the existing run | ✅ | 472 of 472 |
| One run per schedule slot (runs = firedCount per schedule trigger) | ✅ | 0 triggers differ |
| Every execution recorded as an attempt | ✅ | 0 runs differ |
| Every lost attempt belongs to a killed worker | ❌ | 39 lost attempts, 3 unexplained |
| Worker memory growth after warm-up < 20 % | ✅ | 139 MB → 127 MB (-8.6 %) |
| Browser task runs ran and succeeded (failures only from killed workers) | ✅ | 480 of 480 succeeded, 0 other failures |
| Workflow runs ran and succeeded (failures only from killed workers) | ✅ | 720 of 720 succeeded, 0 other failures |

## Runs

| Status | Count |
|---|---|
| failed | 964 |
| succeeded | 17375 |
| timed_out | 472 |
| **total** | **18811** |

- Runs re-executed after a worker was killed: 37 (each recorded as an extra attempt marked as a recovery)
- Dead-lettered runs (retryable failures out of attempts): 964
- Attempts recorded: 19799

## Injected kills

- 2026-12-08T05:10:15.233Z: soak-w1-g2
- 2026-12-08T05:17:44.028Z: soak-w2-g3
- 2026-12-08T05:25:05.943Z: soak-w1-g4
- 2026-12-08T05:32:15.429Z: soak-w2-g5
- 2026-12-08T05:39:20.274Z: soak-w1-g6
- 2026-12-08T05:46:40.704Z: soak-w2-g7
- 2026-12-08T05:54:00.838Z: soak-w1-g8
- 2026-12-08T06:01:15.460Z: soak-w2-g9
- 2026-12-08T06:08:20.237Z: soak-w1-g10
- 2026-12-08T06:15:28.120Z: soak-w2-g11
- 2026-12-08T06:22:39.353Z: soak-w1-g12
- 2026-12-08T06:29:45.435Z: soak-w2-g13
- 2026-12-08T06:37:00.973Z: soak-w1-g14
- 2026-12-08T06:44:21.949Z: soak-w2-g15
- 2026-12-08T06:51:30.583Z: soak-w1-g16
- 2026-12-08T06:58:45.358Z: soak-w2-g17
- 2026-12-08T07:05:50.927Z: soak-w1-g18
- 2026-12-08T07:12:56.018Z: soak-w2-g19
- 2026-12-08T07:20:31.137Z: soak-w1-g20
- 2026-12-08T07:27:41.201Z: soak-w2-g21
- 2026-12-08T07:34:57.895Z: soak-w1-g22
- 2026-12-08T07:42:16.066Z: soak-w2-g23
- 2026-12-08T07:49:21.923Z: soak-w1-g24
- 2026-12-08T07:56:30.884Z: soak-w2-g25
- 2026-12-08T08:03:36.679Z: soak-w1-g26
- 2026-12-08T08:10:45.549Z: soak-w2-g27
- 2026-12-08T08:18:00.590Z: soak-w1-g28
- 2026-12-08T08:25:15.840Z: soak-w2-g29
- 2026-12-08T08:32:30.973Z: soak-w1-g30
- 2026-12-08T08:40:00.162Z: soak-w2-g31
- 2026-12-08T08:47:15.326Z: soak-w1-g32
- 2026-12-08T08:54:40.327Z: soak-w2-g33
- 2026-12-08T09:01:45.301Z: soak-w1-g34

## Worker 0 memory (RSS, MB, sampled each minute)

1:169 · 2:157 · 3:167 · 4:167 · 5:159 · 6:159 · 7:131 · 8:143 · 9:143 · 10:141 · 11:144 · 12:145 · 13:163 · 14:163 · 15:160 · 16:159 · 17:144 · 18:146 · 19:147 · 20:142 · 21:137 · 22:142 · 23:140 · 24:140 · 25:140 · 26:140 · 27:139 · 28:138 · 29:132 · 30:133 · 31:132 · 32:133 · 33:135 · 34:134 · 35:135 · 36:134 · 37:136 · 38:142 · 39:140 · 40:139 · 41:139 · 42:140 · 43:139 · 44:135 · 45:137 · 46:138 · 47:138 · 48:140 · 49:148 · 50:148 · 51:148 · 52:138 · 53:138 · 54:141 · 55:139 · 56:138 · 57:141 · 58:142 · 59:147 · 60:147 · 61:147 · 62:146 · 63:140 · 64:138 · 65:139 · 66:138 · 67:140 · 68:121 · 69:119 · 70:123 · 71:124 · 72:123 · 73:123 · 74:122 · 75:132 · 76:133 · 77:131 · 78:133 · 79:133 · 80:133 · 81:131 · 82:122 · 83:126 · 84:126 · 85:124 · 86:127 · 87:135 · 88:135 · 89:133 · 90:127 · 91:127 · 92:124 · 93:126 · 94:126 · 95:135 · 96:137 · 97:133 · 98:134 · 99:134 · 100:134 · 101:133 · 102:128 · 103:128 · 104:127 · 105:125 · 106:128 · 107:127 · 108:135 · 109:135 · 110:126 · 111:135 · 112:135 · 113:135 · 114:131 · 115:127 · 116:134 · 117:134 · 118:134 · 119:135 · 120:132 · 121:129 · 122:125 · 123:124 · 124:126 · 125:123 · 126:126 · 127:125 · 128:130 · 129:136 · 130:134 · 131:135 · 132:135 · 133:137 · 134:135 · 135:125 · 136:123 · 137:121 · 138:123 · 139:123 · 140:121 · 141:127 · 142:125 · 143:127 · 144:123 · 145:121 · 146:126 · 147:127 · 148:136 · 149:133 · 150:135 · 151:132 · 152:128 · 153:128 · 154:127 · 155:126 · 156:127 · 157:127 · 158:126 · 159:125 · 160:128 · 161:131 · 162:136 · 163:133 · 164:148 · 165:139 · 166:132 · 167:125 · 168:123 · 169:126 · 170:126 · 171:126 · 172:124 · 173:127 · 174:127 · 175:127 · 176:126 · 177:128 · 178:128 · 179:137 · 180:151 · 181:152 · 182:151 · 183:127 · 184:127 · 185:126 · 186:137 · 187:137 · 188:135 · 189:124 · 190:132 · 191:132 · 192:136 · 193:136 · 194:136 · 195:136 · 196:130 · 197:131 · 198:129 · 199:127 · 200:128 · 201:126 · 202:126 · 203:125 · 204:136 · 205:136 · 206:135 · 207:134 · 208:132 · 209:132 · 210:132 · 211:132 · 212:136 · 213:153 · 214:154 · 215:152 · 216:154 · 217:153 · 218:132 · 219:130 · 220:126 · 221:127 · 222:132 · 223:134 · 224:134 · 225:132 · 226:131 · 227:124 · 228:126 · 229:126 · 230:127 · 231:127 · 232:127 · 233:127
