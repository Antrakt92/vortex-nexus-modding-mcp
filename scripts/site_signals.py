"""Small, self-contained illustrations for the public workflow examples."""

from html import escape


# All examples use fictional data. Each row is an icon, a label and its ink.
FILES = ("Nexus Mods", [("mountain", "File 456", "sky"), ("city", "File 567", "amber"),
                        ("target", "File 678", "lilac")])
MATCHES = ("Vortex", [("check", "Found", "lime"), ("copies", "2 matches", "amber"),
                      ("question", "Not seen", "mist")])
CLIENT = ("Your PC", [("chat", "AI client", "sky")])

# A fan-in means several inputs share a result. A fan-out shows separate
# observations, never automatic approval of actions on the user's computer.
SCENES = {
    "collection-downloads": ("Which files do I have?", FILES, MATCHES),
    "mod-conflicts": ("What overlaps?",
                      ("Vortex mods", [("mountain", "Alpine Weather", "sky"), ("city", "City Lights", "amber")]),
                      ("Shared file", [("warning", "sky.archive", "amber")])),
    "operation-timeout": ("Did the install finish?",
                          ("Lost reply", [("broken", "Timeout", "amber")]),
                          ("Receipt", [("check", "Installed", "lime"), ("off", "Disabled", "mist")])),
    "deployment-pending": ("Do I need to deploy?",
                           ("Vortex", [("layers", "Profile", "sky")]),
                           ("Two checks", [("clock", "Pending", "amber"), ("pause", "Idle", "sky")])),
    "tracked-zip": ("Use the ZIP I have",
                    ("Downloads", [("zip", "Mod.zip", "amber")]),
                    ("Vortex", [("check", "Installed", "lime"), ("off", "Disabled", "mist")])),
    "mod-updates": ("Who uses this version?",
                    ("Installed", [("mountain", "Mod v1", "sky")]),
                    ("Profiles", [("off", "Current", "mist"), ("on", "Second", "lime")])),
    "quickstart": ("Connect on Windows", CLIENT,
                   ("Same PC", [("layers", "Vortex", "lime")])),
    "compare": ("Check the whole batch", FILES, ("One reply", [("list", "3 results", "lime")])),
    "review": ("Check before changing",
               ("Vortex", [("person", "Profile", "sky"), ("zip", "Archive", "amber"),
                           ("branch", "Rules", "lilac")]),
               ("Your choice", [("eye", "Review", "lime")])),
}

GLYPHS = {
    "pause": "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M9 9v6M15 9v6",
    "check": "M4 13l5 5L21 6",
    "copies": "M9 3h12v13H9zM5 8H3v13h12v-2",
    "question": "M7 8a5 5 0 1 1 8 4c-2 1-3 2-3 4m0 4h.1",
    "target": "M12 1v6m0 10v6M1 12h6m10 0h6M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0",
    "warning": "M12 3 2 21h20L12 3Zm0 6v5m0 3h.1",
    "chat": "M3 4h18v13H10l-6 4v-4H3zM7 9h10M7 12h5",
    "broken": "M3 8a15 15 0 0 1 17 0M6 12a10 10 0 0 1 12 0M10 16a4 4 0 0 1 4 0M12 20h.1M2 2l20 20",
    "off": "M7 6h10a6 6 0 0 1 0 12H7A6 6 0 0 1 7 6M5 12a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0",
    "on": "M7 6h10a6 6 0 0 1 0 12H7A6 6 0 0 1 7 6M15 12a2.1 2.1 0 1 0 4.2 0 2.1 2.1 0 1 0-4.2 0",
    "clock": "M3 12a9 9 0 1 0 18 0 9 9 0 1 0-18 0M12 6v6l4 2",
    "layers": "M2 8 12 3l10 5-10 5zM2 12l10 5 10-5M2 16l10 5 10-5",
    "zip": "M5 2h10l4 4v16H5ZM11 3h1m0 3h1m-2 3h1m0 3h1m-3 3h4v4h-4z",
    "list": "M3 6h1m4 0h13M3 12h1m4 0h13M3 18h1m4 0h13",
    "person": "M8 7a4 4 0 1 0 8 0 4 4 0 0 0-8 0ZM4 21a8 7 0 0 1 16 0Z",
    "branch": "M6 4v16M6 14q12 0 12-10M3 4h6M15 4h6M3 20h6",
    "eye": "M2 12Q12 -2 22 12 12 26 2 12ZM9 12a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
}


def glyph(name):
    if name == "mountain":
        return ('<path fill="#94efdc" d="M1 20 9 5l4 7 3-4 7 12Z"/>'
                '<path fill="#269594" d="m9 5 1 8 4 7H2l5-8 1 2Z"/>'
                '<circle fill="#ffebae" cx="16" cy="5" r="2"/>')
    if name == "city":
        return ('<path fill="#ff9769" d="M2 20V9h5v11h2V5h2V1h1v4h3v15h2V8h5v12Z"/>'
                '<path stroke="#ffe19c" stroke-width="2" stroke-dasharray="2 2" d="M4 11v9m8-13v13m7-10v10"/>')
    return (f'<path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" '
            f'stroke-linejoin="round" d="{GLYPHS[name]}"/>')


def hub():
    return """<g transform="translate(250 166)">
<circle r="51" fill="#08171f" stroke="#719a6b" stroke-width="1"/>
<circle class="orbit" r="46" fill="none" stroke="#c1f775" stroke-width="2" stroke-dasharray="32 13 4 23"/>
<rect x="-32" y="-32" width="64" height="64" rx="17" fill="#c6f474"/>
<path fill="#101e25" d="M-22-17h11L0 4l11-21h11L0 22Z"/>
<circle cy="-16" r="4" fill="#101e25"/>
<text class="hub-name" y="76">MCP</text></g>"""


def strand(path, delay, tone):
    return (f'<g class="strand {tone}" style="--beat:{delay:.2f}s">'
            f'<path d="{path}"/><path class="spark" pathLength="100" d="{path}"/>'
            f'<path class="pulse" pathLength="100" d="{path}"/></g>')


def caption(label):
    if len(label) <= 11:
        return f'<text x="-24" y="6">{escape(label)}</text>'
    first, rest = label.split(" ", 1)
    return (f'<text x="-24" y="-2">{escape(first)}'
            f'<tspan x="-24" dy="18">{escape(rest)}</tspan></text>')


def column(heading, rows, output):
    center = 419 if output else 81
    edge = 347 if output else 153
    wires, tiles = [], []
    for i, (name, label, tone) in enumerate(rows):
        y = 166 + (2 * i + 1 - len(rows)) * 30
        delay = i * .54 + (1.12 if output else 0)
        wire = (f"M250 166C325 166 293 {y} {edge} {y}" if output
                else f"M{edge} {y}C207 {y} 175 166 250 166")
        wires.append(strand(wire, delay, tone))
        behind = ('<rect x="-68" y="-29" width="146" height="48" rx="13" fill="#613e21" '
                  'stroke="currentColor"/>' if name == "copies" else "")
        tiles.append(f'<g transform="translate({center} {y})" class="tile {tone} icon-{name}" '
                     f'style="--beat:{delay + (0.85 if output else 0):.2f}s">'
                     f'{behind}<rect class="shell" x="-73" y="-24" width="146" height="48" rx="13"/>'
                     '<rect class="inset" x="-66" y="-17" width="34" height="34" rx="8"/>'
                     f'<g transform="translate(-61 -12)"><g class="glyph">{glyph(name)}</g></g>'
                     f'{caption(label)}</g>')
    title = (f'<text class="end-name" x="{center}" y="{166 - 30 * len(rows) - 13}">'
             f'{escape(heading)}</text>')
    return "".join(wires) + title + "".join(tiles)


def figure(kind, hidden=False):
    question, left, right = SCENES[kind]
    label = (f'Example. {question}' + (' ' if question.endswith('?') else '. ') + '. '.join(
        name + ' · ' + ', '.join(text for _, text, _ in rows) for name, rows in (left, right)))
    return (f'<svg class="signal" data-scene="{kind}" viewBox="0 -16 500 284" role="img" '
            f'aria-label="{escape(label)}"{" hidden" if hidden else ""}>'
            '<g class="prompt" transform="translate(250 12)"><rect x="-171" y="-24" width="342" height="46" rx="23" '
            'fill="#0b1c25" stroke="#557583"/><path transform="translate(-144 0)" fill="#c6f474" '
            'd="M0-12Q1-1 11 0 1 1 0 12-1 1-11 0-1-1 0-12M10-13l1 3 3 1-3 1-1 3-1-3-3-1 3-1Z"/>'
            f'<text x="-16" y="6" class="question">{escape(question)}</text>'
            '<text x="121" y="5" class="sample">DEMO</text></g>'
            + column(*left, False) + column(*right, True) + hub() + '</svg>')


def catalog(tools):
    # One dot per real tool, in the same order as the searchable details.
    dots = []
    pitch = min(20, 162 / max(1, (len(tools) + 8) // 9))
    for i, tool in enumerate(tools):
        x, y = 325 + (i % 9) * 19, 84 + (i // 9) * pitch
        tone = "lime" if tool["annotations"]["readOnlyHint"] else "amber"
        dots.append(f'<rect class="tool-dot {tone}" x="{x}" y="{y:.1f}" '
                    f'width="12" height="{pitch * .65:.1f}" rx="3" '
                    f'style="--beat:{1.86 + .09 * (i % 9):.2f}s"/>')
    return ('<svg class="signal" data-scene="tools" viewBox="0 0 500 302" aria-hidden="true">'
            + column("Your query", [("target", "Filter", "sky")], False)
            + strand("M250 166H320", 1.12, "sky") + hub()
            + f'<text data-total="" class="total" x="407" y="56">{len(tools)} tools</text>'
            + "".join(dots)
            + '<rect x="95" y="278" width="12" height="12" rx="3" fill="#c1fa7e"/>'
              '<text x="116" y="290">Read only</text>'
              '<rect x="224" y="278" width="12" height="12" rx="3" fill="#ffc078"/>'
              '<text x="246" y="290">Possible changes</text></svg>')


def reel(names):
    return "".join(figure(name, hidden=i != 0) for i, name in enumerate(names))


def illustration(path, tools, guides):
    if path == "tools/":
        art = catalog(tools)
    elif path == "guides/":
        art = reel(guides)
    else:
        art = figure(path.rstrip("/").split("/")[-1])
    return ('<aside class="illustration" aria-label="Visual walkthrough">'
            '<div class="instruments"><div class="visual">' + art + '</div>'
            '<button type="button" class="motion" hidden aria-label="Pause illustration" title="Pause illustration">'
            '<svg viewBox="0 0 16 16" width="14" height="14" fill="currentColor" aria-hidden="true">'
            '<path class="pause" d="M3 2h3.5v12H3zm6.5 0H13v12H9.5z"/>'
            '<path class="play" d="M3 1 14 8 3 15z"/></svg></button></div></aside>')
