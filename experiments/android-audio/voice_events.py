"""Summarise hands-free link events from a local Android Bluetooth HCI snoop file."""
import argparse
import struct
import zipfile
from pathlib import Path

HEADER = struct.Struct(">IIIIQ")
REASON = {0x08: "link timeout", 0x13: "remote termination", 0x14: "remote resources",
          0x15: "remote power-off", 0x16: "local host termination",
          0x22: "controller response timeout"}


def sessions(stream):
    if stream.read(16) != b"btsnoop\0"+struct.pack(">II", 1, 1002):
        raise ValueError("Expected Android btsnoop H4")
    calls, classic = {}, {}
    while header := stream.read(HEADER.size):
        if len(header) != HEADER.size:
            raise ValueError("Truncated header")
        original, size, flags, dropped, time = HEADER.unpack(header)
        if size > original or size > 65540:
            raise ValueError("Invalid packet size")
        packet = stream.read(size)
        if len(packet) != size:
            raise ValueError("Truncated packet")
        # Ignore payload traffic. Only HCI connection events and host disconnect commands.
        if len(packet) < 7:
            continue
        handle = int.from_bytes(packet[4:6], "little")
        if packet[:3] == b"\x01\x06\x04":
            if handle in calls:
                calls[handle][1] = time
        elif packet[0] == 4 and packet[3] == 0:
            if packet[1] in (3, 0x2c) and len(packet) >= 13:
                if packet[12] == 1:
                    classic[handle] = packet[6:12]
                elif packet[12] in (0, 2):
                    calls[handle] = [time, None, packet[6:12]]
            elif packet[1] == 5:
                if handle in calls:
                    start, cmd, peer = calls.pop(handle)
                    reason = packet[6]
                    label = REASON.get(reason, "other")
                    duration = (time-start)/1000
                    request = "not observed" if cmd is None else f"{(cmd-start)/1000:.1f} ms"
                    yield f"Voice channel {duration:.1f} ms, reason 0x{reason:02x} ({label}), phone disconnect command at {request}"
                if handle in classic:
                    peer = classic.pop(handle)
                    for key in [k for k,v in calls.items() if v[2] == peer]:
                        del calls[key]
                        yield f"Classic link dropped while voice active, reason 0x{packet[6]:02x}"


def report(path):
    if not zipfile.is_zipfile(path):
        with path.open("rb") as f:
            yield from sessions(f)
        return
    with zipfile.ZipFile(path) as z:
        for member in z.infolist():
            if Path(member.filename).name.lower() not in ("btsnoop_hci.log", "btsnoop_hci.log.last"):
                continue
            if member.file_size > 256*1024*1024:
                raise ValueError("Snoop log too large")
            with z.open(member) as f:
                yield from sessions(f)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("file", type=Path)
    args = parser.parse_args()
    try:
        rows = list(report(args.file))
    except (OSError, ValueError, RuntimeError, zipfile.BadZipFile):
        raise SystemExit("Could not read an Android Bluetooth HCI snoop log.")
    print("\n".join(rows[-10:]) or "No completed voice channels found in supported logs.")
