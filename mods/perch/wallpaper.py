"""Import a local background on Windows or Linux using only the standard library."""
from binascii import crc32
import json
from pathlib import Path
import re
import struct
import sys
import uuid


def dimensions(data):
    # Check the container before storing it. Herdr decodes the actual pixels.
    if data.startswith(b'\x89PNG\r\n\x1a\n\0\0\0\rIHDR'):
        pos = 8
        pixels = False
        while pos + 12 <= len(data):
            size, kind = struct.unpack_from('>I4s', data, pos)
            end = pos + 8 + size
            if end + 4 > len(data) or crc32(memoryview(data)[pos+4:end]) != struct.unpack_from('>I', data, end)[0]:
                break
            if kind == b'IDAT' and size:
                pixels = True
            if kind == b'IEND' and not size and pixels and end + 4 == len(data):
                return 'png', *struct.unpack_from('>II', data, 16)
            pos = end + 4
    elif data.startswith(b'\xff\xd8') and data.endswith(b'\xff\xd9'):
        pos = 2
        frame = None
        while pos + 4 <= len(data) and data[pos] == 0xff:
            mark = data[pos+1]
            if mark == 0xff:
                pos += 1
                continue
            size = struct.unpack_from('>H', data, pos+2)[0]
            if size < 2 or pos + 2 + size > len(data):
                break
            if mark in (0xc0, 0xc1, 0xc2) and size >= 11:
                height, width = struct.unpack_from('>HH', data, pos+5)
                frame = ('jpg', width, height)
            if mark == 0xda and frame and size >= 8 and pos + size + 4 < len(data):
                return frame
            pos += 2 + size
    raise ValueError('Expected a PNG or JPEG image')


def import_image(source, directory):
    if not source.is_absolute() or not source.is_file() or source.is_symlink():
        raise ValueError('Expected a local file')
    limit = 64 * 1024 * 1024
    with source.open('rb') as stream:
        data = stream.read(limit + 1)
    if len(data) > limit:
        raise ValueError('Image exceeds 64 MiB')
    ext, w, h = dimensions(data)
    if not w or not h or w * h > 100_000_000:
        raise ValueError('Invalid image size')
    directory.mkdir(parents=True, exist_ok=True)
    if directory.is_symlink() or directory.resolve() != directory.parent.resolve() / directory.name:
        raise ValueError('Unexpected destination')
    name = source.name
    if source.parent.resolve() != directory.resolve() or not re.fullmatch(r'[\w.-]+\.(png|jpe?g)', name, re.I | re.ASCII):
        name = 'perch-' + uuid.uuid4().hex + '.' + ext
        output = directory / name
        with output.open('xb') as out:
            out.write(data)
    return dict(path='backgrounds/' + name, ratio=w / h)


if __name__ == '__main__':
    print(json.dumps(import_image(Path(sys.argv[1]), Path(__file__).resolve().parents[2] / 'backgrounds')))
