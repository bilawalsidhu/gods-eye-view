"""Make a station model's far copy: the same model with smaller textures.

    python3 scripts/build-far-station-model.py public/models/iss.glb public/models/iss-far.glb

Drawn a hundred or two pixels wide, a station samples only the small mipmap
levels of its textures, yet every level is held in GPU memory. The far copy
has the third level (a quarter of the side) as its largest, so at that size it
draws the same picture to the eye. Geometry, nodes and materials are copied as they are.
Needs Pillow.
"""

import io
import json
import struct
import sys

import PIL.Image

SHRINK = 4


def main(source: str, target: str) -> None:
    with open(source, 'rb') as file:
        data = file.read()
    json_length = struct.unpack('<I', data[12:16])[0]
    model = json.loads(data[20 : 20 + json_length])
    binary = data[20 + json_length + 8 :]

    textures = {image['bufferView'] for image in model['images']}
    out = bytearray()
    for index, view in enumerate(model['bufferViews']):
        start = view.get('byteOffset', 0)
        chunk = binary[start : start + view['byteLength']]
        if index in textures:
            image = PIL.Image.open(io.BytesIO(chunk))
            small = image.reduce(SHRINK)  # a box filter, as mipmaps are made
            packed = io.BytesIO()
            small.save(packed, 'WEBP', lossless=True, quality=100, method=6)
            chunk = packed.getvalue()
        out.extend(b'\0' * (-len(out) % 4))
        view['byteOffset'] = len(out)
        view['byteLength'] = len(chunk)
        out.extend(chunk)
    out.extend(b'\0' * (-len(out) % 4))
    model['buffers'][0]['byteLength'] = len(out)

    text = json.dumps(model, separators=(',', ':')).encode()
    text += b' ' * (-len(text) % 4)
    total = 12 + 8 + len(text) + 8 + len(out)
    with open(target, 'wb') as file:
        file.write(struct.pack('<4sII', b'glTF', 2, total))
        file.write(struct.pack('<I4s', len(text), b'JSON') + text)
        file.write(struct.pack('<I4s', len(out), b'BIN\0') + out)


if __name__ == '__main__':
    main(*sys.argv[1:3])
