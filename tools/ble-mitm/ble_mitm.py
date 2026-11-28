#!/usr/bin/env python3
"""
BLE man-in-the-middle relay (Linux / BlueZ).

    phone app  <──BLE──>  this laptop (fake scale)  <──BLE──>  real scale

1. Scans for the real scale and records its advertisement.
2. Connects to it as a central (the scale stops advertising once connected).
3. Clones its GATT services/characteristics as a local GATT server and advertises
   with the same name, manufacturer data and service UUIDs.
4. When the vendor app connects to the clone, every read / write / notification is
   forwarded to the other side and logged with timestamps.

Usage:
    .venv/bin/python ble_mitm.py                    # finds a device named "QN-Scale"
    .venv/bin/python ble_mitm.py --name Arboleaf
    .venv/bin/python ble_mitm.py --address AA:BB:CC:DD:EE:FF
"""

import argparse
import asyncio
import datetime as dt
import pathlib
import signal
import sys

from bleak import BleakClient, BleakScanner
from bleak.backends.characteristic import BleakGATTCharacteristic
from dbus_fast import BusType, Variant
from dbus_fast.aio import MessageBus
from dbus_fast.service import PropertyAccess, ServiceInterface, dbus_property, method

BLUEZ = "org.bluez"
APP_PATH = "/org/scalebridge/mitm"
ADV_PATH = "/org/scalebridge/mitm/adv0"
SKIP_SERVICES = {"00001800-0000-1000-8000-00805f9b34fb", "00001801-0000-1000-8000-00805f9b34fb"}
ALLOWED_FLAGS = ["read", "write", "write-without-response", "notify", "indicate"]


# ─── logging ──────────────────────────────────────────────────────────────────

class Log:
    def __init__(self, path: pathlib.Path):
        path.parent.mkdir(parents=True, exist_ok=True)
        self.file = path.open("a", buffering=1)
        self.path = path

    def __call__(self, direction: str, what: str, data: bytes | None = None):
        ts = dt.datetime.now().strftime("%H:%M:%S.%f")[:-3]
        hexs = f"  {data.hex(' ')}" if data is not None else ""
        line = f"{ts}  {direction:<11} {what}{hexs}"
        colour = {"APP→SCALE": "\033[33m", "SCALE→APP": "\033[36m", "ERROR": "\033[31m"}.get(direction, "")
        print(f"{colour}{line}\033[0m" if colour else line, flush=True)
        self.file.write(line + "\n")


def short(uuid: str) -> str:
    u = uuid.lower()
    if u.startswith("0000") and u.endswith("-0000-1000-8000-00805f9b34fb"):
        return u[4:8].upper()
    return u


# ─── BlueZ GATT server objects ───────────────────────────────────────────────

class Characteristic(ServiceInterface):
    def __init__(self, relay: "Relay", path: str, service_path: str, upstream: BleakGATTCharacteristic):
        super().__init__("org.bluez.GattCharacteristic1")
        self.relay = relay
        self.path = path
        self.service_path = service_path
        self.up = upstream
        self.uuid = upstream.uuid
        self.flags = [f for f in upstream.properties if f in ALLOWED_FLAGS]
        self.value = b""
        self.notifying = False
        self.on_notify = None

    def upstream(self) -> BleakGATTCharacteristic:
        """Current upstream characteristic (the scale may have reconnected since startup)."""
        if not self.relay.connected():
            raise RuntimeError("real scale not connected — tap it to wake it")
        ch = self.relay.client.services.get_characteristic(self.uuid)
        if ch is None:
            raise RuntimeError(f"characteristic {short(self.uuid)} missing after reconnect")
        return ch

    def managed_props(self):
        return {
            "UUID": Variant("s", self.up.uuid),
            "Service": Variant("o", self.service_path),
            "Flags": Variant("as", self.flags),
        }

    @dbus_property(access=PropertyAccess.READ)
    def UUID(self) -> "s":
        return self.up.uuid

    @dbus_property(access=PropertyAccess.READ)
    def Service(self) -> "o":
        return self.service_path

    @dbus_property(access=PropertyAccess.READ)
    def Flags(self) -> "as":
        return self.flags

    @dbus_property(access=PropertyAccess.READ)
    def Value(self) -> "ay":
        return self.value

    @dbus_property(access=PropertyAccess.READ)
    def Notifying(self) -> "b":
        return self.notifying

    @method()
    async def ReadValue(self, options: "a{sv}") -> "ay":
        name = short(self.up.uuid)
        try:
            data = bytes(await self.relay.client.read_gatt_char(self.upstream()))
            self.value = self.relay.to_app(data)
            self.relay.log("APP→SCALE", f"read {name} →", data)
        except Exception as e:  # serve the cached value if the scale fails
            self.relay.log("ERROR", f"read {name} failed ({e}); serving cache", self.value)
        return self.value

    @method()
    async def WriteValue(self, value: "ay", options: "a{sv}"):
        name = short(self.up.uuid)
        kind = options.get("type").value if "type" in options else "request"
        response = kind != "command" and "write" in self.flags
        self.relay.log("APP→SCALE", f"write {name} ({'req' if response else 'cmd'})", bytes(value))
        try:
            await self.relay.client.write_gatt_char(self.upstream(), self.relay.to_scale(bytes(value)), response=response)
        except Exception as e:
            self.relay.log("ERROR", f"forward write {name} failed: {e}")

    @method()
    async def StartNotify(self):
        if self.notifying:
            return
        name = short(self.up.uuid)
        self.relay.log("APP→SCALE", f"subscribe {name}")

        def on_notify(_c: BleakGATTCharacteristic, data: bytearray):
            self.relay.log("SCALE→APP", f"notify {name}", bytes(data))
            self.value = self.relay.to_app(bytes(data))
            self.emit_properties_changed({"Value": self.value})

        self.on_notify = on_notify
        self.notifying = True
        self.emit_properties_changed({"Notifying": True})
        try:
            await self.relay.client.start_notify(self.upstream(), on_notify)
        except Exception as e:
            self.relay.log("ERROR", f"subscribe {name} upstream failed: {e}")

    @method()
    async def StopNotify(self):
        if not self.notifying:
            return
        self.relay.log("APP→SCALE", f"unsubscribe {short(self.up.uuid)}")
        self.notifying = False
        self.emit_properties_changed({"Notifying": False})
        try:
            await self.relay.client.stop_notify(self.upstream())
        except Exception:
            pass


class Service(ServiceInterface):
    def __init__(self, path: str, uuid: str):
        super().__init__("org.bluez.GattService1")
        self.path = path
        self.uuid = uuid
        self.chars: list[Characteristic] = []

    def managed_props(self):
        return {
            "UUID": Variant("s", self.uuid),
            "Primary": Variant("b", True),
            "Characteristics": Variant("ao", [c.path for c in self.chars]),
        }

    @dbus_property(access=PropertyAccess.READ)
    def UUID(self) -> "s":
        return self.uuid

    @dbus_property(access=PropertyAccess.READ)
    def Primary(self) -> "b":
        return True

    @dbus_property(access=PropertyAccess.READ)
    def Characteristics(self) -> "ao":
        return [c.path for c in self.chars]


class Application(ServiceInterface):
    def __init__(self):
        super().__init__("org.freedesktop.DBus.ObjectManager")
        self.services: list[Service] = []

    @method()
    def GetManagedObjects(self) -> "a{oa{sa{sv}}}":
        out = {}
        for s in self.services:
            out[s.path] = {"org.bluez.GattService1": s.managed_props()}
            for c in s.chars:
                out[c.path] = {"org.bluez.GattCharacteristic1": c.managed_props()}
        return out


class Advertisement(ServiceInterface):
    def __init__(self, name: str, service_uuids: list[str], manufacturer: dict[int, bytes], service_data: dict[str, bytes]):
        super().__init__("org.bluez.LEAdvertisement1")
        self.name = name
        self.service_uuids = service_uuids
        self.manufacturer = manufacturer
        self.service_data = service_data

    @dbus_property(access=PropertyAccess.READ)
    def Type(self) -> "s":
        return "peripheral"

    @dbus_property(access=PropertyAccess.READ)
    def LocalName(self) -> "s":
        return self.name

    @dbus_property(access=PropertyAccess.READ)
    def ServiceUUIDs(self) -> "as":
        return self.service_uuids

    @dbus_property(access=PropertyAccess.READ)
    def ManufacturerData(self) -> "a{qv}":
        return {k: Variant("ay", v) for k, v in self.manufacturer.items()}

    @dbus_property(access=PropertyAccess.READ)
    def ServiceData(self) -> "a{sv}":
        return {k: Variant("ay", v) for k, v in self.service_data.items()}

    @method()
    def Release(self):
        pass


# ─── relay ────────────────────────────────────────────────────────────────────

class Relay:
    def __init__(self, args):
        self.args = args
        stamp = dt.datetime.now().strftime("%Y%m%d-%H%M%S")
        self.log = Log(pathlib.Path(__file__).parent / "logs" / f"mitm-{stamp}.log")
        self.client: BleakClient = None  # type: ignore[assignment]
        self.device = None
        self.chars: list[Characteristic] = []
        self.done = asyncio.Event()
        self.reconnecting = False
        # Little-endian MAC bytes, e.g. FF:07:00:20:52:49 -> 49 52 20 00 07 ff
        self.scale_mac: bytes | None = None
        self.local_mac: bytes | None = None

    def to_app(self, data: bytes) -> bytes:
        """Replace the scale's MAC (as embedded by the firmware) with the laptop's."""
        if self.scale_mac and self.local_mac and self.scale_mac in data:
            return data.replace(self.scale_mac, self.local_mac)
        return data

    def to_scale(self, data: bytes) -> bytes:
        if self.scale_mac and self.local_mac and self.local_mac in data:
            return data.replace(self.local_mac, self.scale_mac)
        return data

    def connected(self) -> bool:
        return self.client is not None and self.client.is_connected

    async def find_scale(self):
        target = self.args.address.upper() if self.args.address else None
        self.log("INFO", f"scanning for {'address ' + target if target else 'name starting with ' + repr(self.args.name)}… "
                         "(wake the scale: tap it until the display lights up)")
        while not self.done.is_set():
            found = await BleakScanner.discover(timeout=5.0, return_adv=True)
            for addr, (dev, adv) in found.items():
                name = adv.local_name or dev.name or ""
                if (target and addr.upper() == target) or (not target and name.startswith(self.args.name)):
                    return dev, adv
            self.log("INFO", "not found yet, still scanning…")
        return None, None

    async def run(self):
        dev, adv = await self.find_scale()
        if dev is None:
            return
        name = adv.local_name or dev.name or "QN-Scale"
        self.log("INFO", f"found {name} [{dev.address}] RSSI {adv.rssi}")
        for cid, data in adv.manufacturer_data.items():
            self.log("INFO", f"  manufacturer data 0x{cid:04X}", data)
        for uuid, data in adv.service_data.items():
            self.log("INFO", f"  service data {short(uuid)}", data)
        self.log("INFO", f"  service UUIDs {[short(u) for u in adv.service_uuids]}")

        # 1. connect upstream
        self.device = dev
        self.client = BleakClient(dev, disconnected_callback=lambda _c: self.on_scale_disconnect())
        await self.client.connect()
        self.log("INFO", "connected to real scale; cloning GATT table")

        # 2. build local GATT clone
        bus = await MessageBus(bus_type=BusType.SYSTEM).connect()
        adapter_path = f"/org/bluez/{self.args.adapter}"
        intro = await bus.introspect(BLUEZ, adapter_path)
        adapter = bus.get_proxy_object(BLUEZ, adapter_path, intro)
        props = adapter.get_interface("org.freedesktop.DBus.Properties")
        local_addr = (await props.call_get("org.bluez.Adapter1", "Address")).value
        if not self.args.keep_mac:
            self.scale_mac = bytes.fromhex(dev.address.replace(":", ""))[::-1]
            self.local_mac = bytes.fromhex(local_addr.replace(":", ""))[::-1]
            self.log("INFO", f"rewriting embedded MAC {dev.address} -> {local_addr} in data sent to the app")
        app = Application()
        for si, svc in enumerate(self.client.services):
            if svc.uuid.lower() in SKIP_SERVICES:
                continue
            spath = f"{APP_PATH}/service{si}"
            s = Service(spath, svc.uuid)
            for ci, ch in enumerate(svc.characteristics):
                c = Characteristic(self, f"{spath}/char{ci}", spath, ch)
                if not c.flags:
                    continue
                if "read" in c.flags:
                    try:
                        c.value = self.to_app(bytes(await self.client.read_gatt_char(ch)))
                    except Exception:
                        pass
                s.chars.append(c)
                self.chars.append(c)
                self.log("INFO", f"  {short(svc.uuid)} / {short(ch.uuid)} [{','.join(c.flags)}]",
                         c.value if c.value else None)
            app.services.append(s)

        bus.export(APP_PATH, app)
        for s in app.services:
            bus.export(s.path, s)
            for c in s.chars:
                bus.export(c.path, c)

        gatt_mgr = adapter.get_interface("org.bluez.GattManager1")
        adv_mgr = adapter.get_interface("org.bluez.LEAdvertisingManager1")
        await gatt_mgr.call_register_application(APP_PATH, {})
        self.log("INFO", "local GATT clone registered")

        # 3. advertise as the scale (fall back to smaller payloads if it doesn't fit in 31 bytes)
        mfr = {cid: self.to_app(bytes(v)) for cid, v in adv.manufacturer_data.items()}
        for cid, v in mfr.items():
            self.log("INFO", f"  advertising manufacturer data 0x{cid:04X}", v)
        variants = [
            (adv.service_uuids, mfr, adv.service_data),
            ([], mfr, adv.service_data),
            ([], mfr, {}),
        ]
        for uuids, mfr, sdata in variants:
            ad = Advertisement(name, list(uuids), dict(mfr), dict(sdata))
            bus.export(ADV_PATH, ad)
            try:
                await adv_mgr.call_register_advertisement(ADV_PATH, {})
                self.log("INFO", f"advertising as '{name}' (uuids={len(uuids)}, mfr={len(mfr)}, sdata={len(sdata)})")
                break
            except Exception as e:
                self.log("ERROR", f"advertisement rejected ({e}); retrying smaller")
                bus.unexport(ADV_PATH)
        else:
            self.log("ERROR", "could not advertise; aborting")
            return

        self.log("INFO", "READY → open the vendor app now and let it connect, then measure (hold the handle).")
        self.log("INFO", "Ctrl-C to stop. The clone keeps advertising if the scale sleeps.")
        self.log("INFO", f"log file: {self.log.path}")
        await self.done.wait()

        try:
            await adv_mgr.call_unregister_advertisement(ADV_PATH)
            await gatt_mgr.call_unregister_application(APP_PATH)
        except Exception:
            pass
        if self.connected():
            await self.client.disconnect()
        self.log("INFO", f"stopped. Full log: {self.log.path}")

    def on_scale_disconnect(self):
        if self.done.is_set():
            return
        self.log("INFO", "real scale disconnected (asleep?) — clone stays up; tap the scale to wake it, reconnecting…")
        if not self.reconnecting:
            asyncio.get_event_loop().create_task(self.reconnect_loop())

    async def reconnect_loop(self):
        self.reconnecting = True
        try:
            while not self.done.is_set() and not self.connected():
                try:
                    dev = await BleakScanner.find_device_by_address(self.device.address, timeout=10.0)
                    if dev is None:
                        continue
                    self.client = BleakClient(dev, disconnected_callback=lambda _c: self.on_scale_disconnect())
                    await self.client.connect()
                    self.log("INFO", "reconnected to real scale")
                    # Re-subscribe on behalf of an app that is still subscribed to the clone.
                    for c in self.chars:
                        if c.notifying and c.on_notify:
                            await self.client.start_notify(c.upstream(), c.on_notify)
                            self.log("INFO", f"re-subscribed {short(c.uuid)} upstream")
                except Exception as e:
                    self.log("ERROR", f"reconnect attempt failed: {e}")
                    await asyncio.sleep(2)
        finally:
            self.reconnecting = False


def main():
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("--name", default="QN-Scale", help="advertised name prefix of the real scale")
    p.add_argument("--address", help="MAC address of the real scale (overrides --name)")
    p.add_argument("--adapter", default="hci0")
    p.add_argument("--keep-mac", action="store_true",
                   help="don't rewrite the scale's MAC embedded in advertisement/packets")
    args = p.parse_args()

    relay = Relay(args)
    loop = asyncio.new_event_loop()
    for sig in (signal.SIGINT, signal.SIGTERM):
        loop.add_signal_handler(sig, relay.done.set)
    try:
        loop.run_until_complete(relay.run())
    except Exception as e:
        relay.log("ERROR", f"{type(e).__name__}: {e}")
        sys.exit(1)


if __name__ == "__main__":
    main()
