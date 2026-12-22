# -*- coding: utf-8 -*-
"""Probe V1MMWX decryption: try known PBKDF2 key derivation and report header bytes."""
import sys, hashlib
from Crypto.Cipher import AES


def try_decrypt(path, appid):
    data = open(path, 'rb').read()
    print(f"file={path} size={len(data)} magic={data[:6]!r}")
    if data[:6] != b'V1MMWX':
        print("NOT V1MMWX")
        return
    body = data[6:]
    for salt in [b'saltiest', b'salt', b'']:
        key = hashlib.pbkdf2_hmac('sha1', appid.encode(), salt, 1000, dklen=32)
        try:
            cipher = AES.new(key[:16], AES.MODE_CBC, key[16:])
            pt = cipher.decrypt(body)
        except Exception as e:
            print(f"  salt={salt!r}: AES error {e}")
            continue
        print(f"  salt={salt!r} -> first16={pt[:16].hex()}  tail={pt[-8:].hex()}")
        for off in (0, 1024):
            if len(pt) > off and pt[off] == 0xBE:
                print(f"  *** found 0xBE at offset {off} ***")


if __name__ == '__main__':
    try_decrypt(sys.argv[1], sys.argv[2])
