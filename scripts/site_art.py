"""Original pixel landscape for the guides. Render with the Python standard library."""
from math import hypot, sin
from random import Random
from struct import pack
from zlib import compress, crc32

WIDTH, HEIGHT = 820, 340
SKY = (8, 15, 21)


def mix(a, b, weight):
    weight = max(0, min(1, weight))
    return tuple(round(x + weight * (y - x)) for x, y in zip(a, b))


def png(pixels, *, alpha=False):
    def chunk(tag, data):
        return pack(">I", len(data)) + tag + data + pack(">I", crc32(tag + data))

    size = pack(">IIBBBBB", len(pixels[0]), len(pixels), 8, 6 if alpha else 2, 0, 0, 0)
    scan = b"".join(b"\0" + b"".join(map(bytes, row)) for row in pixels)
    return (b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", size) +
            chunk(b"IDAT", compress(scan, 9)) + chunk(b"IEND", b""))


def landscape(planes=None):
    rng = Random(1977)
    rand, pick = rng.randint, rng.choice
    w, h = WIDTH, HEIGHT
    sun, level, sea = 598, 121, 232
    image = [[SKY] * w for _ in range(h)]

    # Keep the poster and the animation in the same coordinate system. The first
    # 250 pixels are behind the copy and are fully masked in both renderings.
    def capture(*, water=False):
        if planes is not None:
            for y, row in enumerate(image):
                # Skip the lake behind the ridges, leaving room for camera drift.
                if water and y >= sea:
                    row = [None] * 430 + row[430:746] + [None] * (w - 746)
                planes.append([(*pixel, 255) if pixel else (0, 0, 0, 0) for pixel in row[250:]])

    def new_plane():
        nonlocal image
        previous = image
        image = [[None] * w for _ in range(h)]
        return previous

    def flatten(previous, *, water=False):
        capture(water=water)
        for row, under in zip(image, previous):
            for i, pixel in enumerate(row):
                if pixel is None:
                    row[i] = under[i]

    def box(x, y, wide, high, color):
        start, end = max(x, 0), min(w, x + wide)
        if end > start:
            for j in range(max(y, 0), min(y + high, h)):
                image[j][start:end] = [color] * (end - start)

    def line(x, y, dx, dy, color):
        n = max(abs(dx), abs(dy), 1)
        for t in range(n + 1):
            box(x + round(dx * t / n), y + round(dy * t / n), 1, 1, color)

    def ridge(keys, rough):
        points = []
        for (start, a), (end, b) in zip(keys, keys[1:]):
            noise = 0
            for x in range(start, end):
                noise = noise * .79 + rng.uniform(-rough, rough)
                points.append(round(a + (b - a) * (x - start) / (end - start) + noise))
        return points

    # Cold sky, concentric haze and a striped setting sun.
    for y in range(sea):
        sky = mix(SKY, (22, 111, 121), (y / sea) ** 1.65)
        for x in range(165, w):
            d = hypot(x - sun, y - level)
            weight = max(0, 1 - d / 224)
            color = mix(sky, (56, 170, 142), int(weight * 24) / 24)
            color = mix(color, (193, 239, 133), max(0, 1 - d / 116) ** 1.6)
            if d <= 65 and (y < level - 9 or (y - level) % 9 >= (y - level + 19) // 17):
                color = mix((241, 255, 188), (164, 232, 85), (y - level + 65) / 130)
            image[y][x] = color
    for _ in range(250):
        x, y = rand(270, w - 1), rand(2, 146)
        if hypot(x - sun, y - level) > 85:
            box(x, y, 1, 1, mix(image[y][x], (200, 255, 228), rng.uniform(.15, .95)))
    for x, y in [(373, 88), (512, 38), (694, 64), (771, 25), (461, 131)]:
        line(x, y - 2, 0, 4, (142, 216, 184))
        line(x - 1, y, 2, 0, (204, 245, 219))
    capture()  # Sky. The animation supplies its own clouds, trails and birds.
    for x, y, n in [(466, 67, 57), (730, 49, 23), (494, 72, 10)]:
        for i in range(n):
            box(x + i, y - i // 2, 1, 1, mix((181, 244, 215), image[y - i // 2][x + i], i / n))
    for x, y, extent in [(431, 86, 62), (738, 87, 67), (526, 126, 48), (688, 137, 65),
                         (356, 108, 91), (484, 102, 40), (631, 154, 52)]:
        for i in range(65):
            xx = rand(x - extent, x + extent)
            yy = y - rand(0, max(1, round(10 * (1 - abs(x - xx) / extent))))
            color = mix(image[yy][min(w - 1, xx)], (164, 233, 165), rng.uniform(.02, .25))
            box(xx, yy, rand(3, 21), pick([1, 1, 1, 2]), color)

    # Mountain folds. Give each peak a jagged, sun-facing edge.
    previous = new_plane()
    for keys, base, rim in [
        ([(0, 191), (342, 121), (403, 161), (477, 99), (527, 169), (560, 144),
          (605, 188), (631, 169), (681, 108), (706, 147), (791, 90), (w, 126)],
         (46, 117, 118), (131, 197, 138)),
        ([(0, 211), (351, 150), (396, 173), (443, 130), (465, 153), (473, 150),
          (538, 202), (576, 178), (636, 206), (679, 164), (703, 171), (798, 98), (w, 111)],
         (22, 76, 91), (68, 151, 127)),
        ([(0, 160), (356, 136), (425, 187), (451, 177), (551, 231),
          (630, 225), (692, 196), (760, 144), (w, 122)],
         (12, 49, 67), (35, 101, 100))]:
        edge = ridge(keys, 2.2)
        for x, y in enumerate(edge):
            for j in range(y, sea):
                image[j][x] = mix(base, rim, (j - y) / 102)
        for x in range(1, w - 1):
            direction = 1 if x < sun else -1
            if edge[x + direction] > edge[x] and rand(0, 3):
                depth = rand(1, 16)
                for j in range(depth):
                    xx = x - direction * j // 2
                    if 0 < xx < w and edge[xx] <= edge[x] + j:
                        box(xx, edge[x] + j, rand(1, 2), 1, mix(rim, base, j / depth))

    flatten(previous)

    # Fictional city lights and their broken reflections.
    previous = new_plane()
    for layer, ink in enumerate([(32, 87, 91), (15, 53, 65), (9, 35, 49)]):
        for i in range(86):
            x = rand(430, 728)
            top = sea - rand(8, 26) - int(38 * max(0, 1 - abs(595 - x) / 55)) + layer * 9
            if x in range(579, 586) or x in range(607, 612):
                top -= 14
            wide = rand(4, 12)
            box(x, top, wide, sea - top, ink)
            box(x, top, 1, sea - top, mix(ink, (133, 216, 155), .52))
            if rand(0, 2) == 1:
                box(x + 2, top - 4, wide // 2, 4, ink)
                box(x + 3, top - 10, 1, 6, ink)
                box(x + 3, top - 10, 1, 1, (224, 255, 135))
            for j in range(top + 2, sea, 3):
                if rand(0, 2) == 1:
                    box(x + 2, j, rand(1, wide - 2), 1, pick([(80, 175, 161), (177, 235, 123), (239, 219, 144)]))
    for x in range(w):
        box(x, sea - 1, 1, 1, pick([(96, 188, 148), (174, 218, 112), (11, 40, 53)]))
    for y in range(sea, h):
        for x in range(300, w):
            sy, sx = 2 * sea - y - 1, min(w - 1, x + rand(-4, 4))
            reflected = image[sy][sx] or previous[sy][sx]
            water = mix((31, 98, 97), SKY, (y - sea) / 82)
            image[y][x] = mix(water, reflected, .34)
    for i in range(1150):
        x, y = rand(366, 773), rand(sea, h - 1)
        lit = abs(x - sun) < rand(10, 54)
        box(x, y, rand(1, 11), 1, mix(image[y][x], (187, 241, 114) if lit else (60, 170, 171),
                                        rng.uniform(.12, .88 if lit else .45)))
    flatten(previous, water=True)

    def fir(x, y, height, ink):
        box(x, y - height, 1, height, ink)
        for j in range(3, height - 1):
            width = max(1, int(j * .17 * rng.uniform(.45, 1.15)))
            for sign in (-1, 1):
                line(x, y - height + j, sign * width, width // 2, ink)

    for keys, ink, size in [
        ([(0, 169), (357, 151), (483, 227), (527, 239), (577, 275), (656, 245),
          (759, 177), (w, 144)], (8, 39, 49), 16),
        ([(0, 193), (339, 185), (400, 226), (444, 223), (536, 276), (604, 323),
          (685, 231), (728, 219), (789, 172), (w, 160)], (7, 27, 38), 34),
        ([(0, 181), (295, 182), (386, 240), (469, 255), (590, 322),
          (693, 262), (747, 258), (w, 212)], (5, 16, 24), 56)]:
        previous = new_plane()
        edge = ridge(keys, 1.3)
        for x, y in enumerate(edge):
            box(x, y, 1, h - y, ink)
            if rand(0, 4) and abs(x - sun) > 46:
                fir(x, y + 3, rand(6, max(7, round(size * min(1, abs(x - sun) / 154)))), ink)
        flatten(previous)

    # Radio relay on the near ridge, with crossed supports and a beacon.
    previous = new_plane()
    ink, glow, lamp = (5, 21, 28), (106, 170, 102), (234, 255, 158)
    x, y = 714, 224
    for j in range(8):
        offset = 8 - j
        for sign in [-1, 1]:
            line(x + sign * offset, y, -sign, -16, ink)
            line(x + sign * offset, y, sign * (1 - 2 * offset), -16, ink)
        line(x - offset, y, offset * 2, 0, ink)
        if j in (1, 3, 5):
            box(x - offset - 2, y - 1, offset * 2 + 5, 3, ink)
            box(x - offset - 2, y, 2, 1, lamp)
        y -= 16
    for i, sign in [(115, 1), (132, -1), (163, 1)]:
        line(x, i, 9 * sign, -3, ink)
        box(x + sign * 9 - 1, i - 11, 3, 13, ink)
        box(x + sign * 9 - 1, i - 10, 1, 10, glow)
    box(x - 1, 86, 3, 29, ink)
    line(x, 68, 0, 26, ink)
    line(x, 112, 59, 96, (15, 54, 57))
    flatten(previous)
    for j in range(52, 83):
        for i in range(x - 15, x + 16):
            image[j][i] = mix(image[j][i], lamp, max(0, 1 - hypot(i - x, j - 67) / 16) ** 3)
    box(x - 1, 66, 3, 3, lamp)
    for i in range(6):
        x1 = rand(635, 665)
        y1 = rand(81, 113)
        line(x1, y1, 2, 1, ink)
        line(x1 + 2, y1 + 1, 2, -2, ink)
    # Reserve room for copy and a quiet transition into the guides.
    for y, row in enumerate(image):
        for x, color in enumerate(row):
            a = max(0, min(1, (x - 250) / 247))
            b = max(0, min(1, (h - y - 5) / 54))
            row[x] = mix(SKY, color, a * a * (3 - 2 * a) * b * b * (3 - 2 * b))
    return image


def social_card(image):
    glyphs = {
        "V": "10001 10001 10001 10001 10001 01010 00100",
        "O": "01110 10001 10001 10001 10001 10001 01110",
        "R": "11110 10001 10001 11110 10100 10010 10001",
        "T": "11111 00100 00100 00100 00100 00100 00100",
        "E": "11111 10000 10000 11110 10000 10000 11111",
        "X": "10001 10001 01010 00100 01010 10001 10001",
        "M": "10001 11011 10101 10101 10001 10001 10001",
        "C": "01111 10000 10000 10000 10000 10000 01111",
        "P": "11110 10001 10001 11110 10000 10000 10000",
    }
    # 1200 x 630 link preview. Keep the title inside the centre safe region.
    banner = [[image[y // 2 + 12][x // 2 + 162] for x in range(1200)] for y in range(630)]
    for j, (word, color) in enumerate([("VORTEX", (243, 250, 241)), ("MCP", (194, 248, 106))]):
        for i, char in enumerate(word):
            for row, bits in enumerate(glyphs[char].split()):
                for col, bit in enumerate(bits):
                    if bit == "1":
                        x = 70 + (i * 6 + col) * 13
                        y = 207 + row * 13 + j * 119
                        for yy in range(y, y + 13):
                            banner[yy][x:x + 13] = [color] * 13
    return png(banner)
