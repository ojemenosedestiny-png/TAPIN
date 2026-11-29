"""
TapIn Reader Helper for the ACR122U (USB NFC reader).

Reads each card's serial number (UID) and TYPES it like a keyboard, then presses Enter.
- At the gate: open the TapIn kiosk page in the browser (full screen). No box to click;
  the kiosk listens on the whole page.
- Assigning cards on the dashboard: click the card number box first, then tap the card.

Keep the browser window in front: the helper types into whatever window has focus.

Setup (once):  pip install pyscard pynput
Run:           python scripts/tapin_reader.py
Stop:          Ctrl+C
"""

import time

from pynput.keyboard import Controller, Key
from smartcard.Exceptions import CardConnectionException, NoCardException
from smartcard.System import readers

GET_UID = [0xFF, 0xCA, 0x00, 0x00, 0x00]        # PC/SC "get card UID"
BUZZER_OFF = [0xFF, 0x00, 0x52, 0x00, 0x00]     # ACR122U: no beep on every read (the kiosk plays its own sounds)

SEPARATOR = ""        # TapIn's own format: 04AFCFA76F2681 (TapIn also accepts colons and lower case)
UPPERCASE = True
PRESS_ENTER = True    # TapIn needs Enter after each card number
SILENCE_BUZZER = True
REMOVED_AFTER = 0.8   # seconds without the card before the same card counts as a new tap
POLL_EVERY = 0.15     # seconds between reads

keyboard = Controller()


def find_reader():
    all_readers = readers()
    for r in all_readers:
        if "ACR122" in str(r) or "PICC" in str(r):
            return r
    return all_readers[0] if all_readers else None


def format_uid(data):
    uid = SEPARATOR.join(f"{b:02x}" for b in data)
    return uid.upper() if UPPERCASE else uid


def type_uid(uid):
    keyboard.type(uid)
    if PRESS_ENTER:
        keyboard.press(Key.enter)
        keyboard.release(Key.enter)


def main():
    reader = find_reader()
    while reader is None:
        print("No reader found. Plug in the ACR122U... (retrying)")
        time.sleep(2)
        reader = find_reader()
    print(f"Using reader: {reader}")
    print("Ready. Keep the TapIn kiosk page in front and tap a card. Ctrl+C to stop.")

    last_uid = None
    last_seen = 0.0
    buzzer_done = False
    while True:
        try:
            conn = reader.createConnection()
            conn.connect()
            if SILENCE_BUZZER and not buzzer_done:
                buzzer_done = True  # tried once; if this reader refuses, the beep is harmless
                try:
                    conn.transmit(BUZZER_OFF)
                except Exception:
                    pass
            data, sw1, sw2 = conn.transmit(GET_UID)
            conn.disconnect()
            if (sw1, sw2) == (0x90, 0x00):
                uid = format_uid(data)
                now = time.monotonic()
                # One entry per tap. A held card that briefly drops out (common on the ACR122U) is the same tap.
                if uid != last_uid or now - last_seen > REMOVED_AFTER:
                    print(f"Card: {uid}")
                    type_uid(uid)
                last_uid = uid
                last_seen = now
        except (NoCardException, CardConnectionException):
            pass  # no card on the reader right now
        except KeyboardInterrupt:
            raise
        except Exception as e:
            print(f"Reader error: {e}. Reconnecting...")
            time.sleep(1)
            reader = find_reader() or reader
            last_uid = None
        time.sleep(POLL_EVERY)


if __name__ == "__main__":
    try:
        main()
    except KeyboardInterrupt:
        print("\nStopped.")
