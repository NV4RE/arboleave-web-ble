# Scale Bridge — Web Bluetooth smart scale

Read your Bluetooth smart scale (e.g. Arboleaf) directly from the browser instead of the vendor app.
No server, no account: measurements are kept in `localStorage` and can be exported as CSV/JSON.

## Run

```sh
npm install
npm run dev        # http://localhost:5173 (localhost counts as a secure context)
npm run build      # static files in dist/ — host anywhere over HTTPS
```

Browser: Chrome / Edge / Opera (desktop or Android). On Linux enable
`chrome://flags/#enable-experimental-web-platform-features`. iOS: Bluefy browser.

## Flow

1. **Instructions**: browser support check plus steps (close the vendor app, wake the scale).
2. **Connect**: button opens the browser's Bluetooth permission and device picker.
3. **Collect**: live weight, auto-save of stable readings, metrics, trend chart, history, export,
   raw packet log. Reconnects automatically when the scale wakes up again.

## Supported protocols (`src/lib/ble/protocols/`)

| Driver | Detected by | Notes |
|---|---|---|
| `qn.ts` | service `0xFFE0` / `0xFFF0` | QN/Yolanda protocol: Arboleaf scales (advertise as `QN-Scale`), including the 8-electrode "ext20" firmware with the scale's own body composition and segment impedances |
| `standard.ts` | service `0x181D` / `0x181B` | Bluetooth SIG Weight Scale & Body Composition |
| `explorer.ts` | fallback | Subscribes to every notify characteristic and logs raw bytes |

Body fat, lean mass and water are estimated in the browser from impedance (Sun et al. 2003 BIA equations)
when the scale doesn't calculate them itself. Treat them as trends, not as medical values.

### Adding a scale

Connect it, step on it, open **Bluetooth packet log** and copy it. Write a driver that implements
`ScaleProtocol` (`src/lib/ble/types.ts`), add it to `PROTOCOLS` in `src/lib/ble/scale.ts`, and add its
service UUID to `OPTIONAL_SERVICES` (Web Bluetooth hides services that aren't listed there).

## Capturing the vendor app's traffic (`tools/ble-mitm/`)

A Python relay that makes this laptop sit between the vendor app and the scale, logging every
packet in both directions. It connects to the real scale, clones its GATT table and advertisement,
and forwards everything the app sends.

```sh
cd tools/ble-mitm
python3 -m venv .venv && .venv/bin/pip install -r requirements.txt
.venv/bin/python ble_mitm.py            # or --address AA:BB:CC:DD:EE:FF
```

Logs are written to `tools/ble-mitm/logs/`. Linux + BlueZ only; the adapter must support the
central and peripheral roles at the same time (check with `bluetoothctl show` → `Roles`).

## Credits & license note

The QN "ext20" handshake, the `0xB1` result layout, and the JieLi AE00 authentication in
`src/lib/ble/protocols/qn/` and `qn.ts` are ported from
[ble-scale-sync](https://github.com/KristianP26/ble-scale-sync) (GPL-3.0), which documents them
from vendor-app captures and the vendor SDK. Because that code is GPL-3.0, this project should be
distributed under GPL-3.0 as well if you share it. The classic QN path follows
[openScale](https://github.com/oliexdev/openScale)'s QNHandler (also GPL-3.0).
