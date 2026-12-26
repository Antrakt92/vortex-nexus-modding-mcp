"""Render the Windows tool catalog from the public, reviewed registry. No host access."""
import argparse
from html import escape
import json
from pathlib import Path
import re

ROOT = Path(__file__).resolve().parents[1]
PAGES = ("index.html", "quickstart/index.html", "icon.svg", "style.css", "llms.txt",
         "sitemap.xml", "tools/index.html", "tools/search.js")
CATALOG = ROOT / "tools/modding/references/mcp-capabilities.json"
SOURCE = "https://github.com/Antrakt92/vortex-nexus-modding-mcp/blob/main/"


def render(template, tools, version):
    cards, topics, names = [], {}, set()
    reads = 0
    for tool in tools:
        name, topic, guide = tool["name"], tool["topic"], tool["guide"]
        read = tool["annotations"]["readOnlyHint"]
        if (not re.fullmatch(r"[a-z][a-z0-9_]+", name) or name in names
                or type(read) is not bool
                or not re.fullmatch(r"(?:docs|tools/modding/vortex-agent)/[\w-]+\.md", guide)):
            raise ValueError(f"Unexpected catalog entry: {name}")
        names.add(name)
        reads += read
        topics[topic] = topics.get(topic, 0) + 1
        schema = tool["inputSchema"]
        fields = schema["properties"]
        required = schema.get("required", [])
        optional = [key for key in fields if key not in required]
        if not set(required).issubset(fields):
            raise ValueError(f"Unknown required field: {name}")
        mode, label = ("read", "Read only") if read else ("effect", "Possible changes")
        rows = [("Task", topic), ("Before calling", tool["requires"]),
                ("Required inputs", ", ".join(required) or "None"),
                ("Optional inputs", ", ".join(optional) or "None"),
                ("Check the result", tool["result"]), ("If blocked", tool["onFailure"])]
        body = "".join(f"<dt>{key}</dt><dd>{escape(value)}</dd>" for key, value in rows)
        cards.append(
            f'<details class="tool" id="{name}" data-mode="{mode}" data-topic="{escape(topic)}">'
            f'<summary><code>{name}</code><small>{label}</small>'
            f'<span>{escape(tool["purpose"])}</span></summary><dl>{body}</dl>'
            f'<p><a href="#{name}">Link to this tool</a> · '
            f'<a href="{SOURCE}{guide}">Workflow guide ↗</a></p></details>')
    if not cards:
        raise ValueError("Empty catalog")
    values = {
        "release": escape(version),
        "overview": f"{len(cards)} tools across {len(topics)} tasks. {reads} carry the read-only hint.",
        "topics": "\n".join(f'<option value="{escape(t)}">{escape(t)} ({n})</option>'
                            for t, n in topics.items()),
        "tools": "\n".join(cards),
    }
    for key, value in values.items():
        marker = f"<!--{key}-->"
        if template.count(marker) != 1:
            raise ValueError(f"Missing or ambiguous template field: {key}")
        template = template.replace(marker, value)
    return template


def build(target):
    tools = json.loads(CATALOG.read_bytes())["tools"]
    version = json.loads((ROOT / "server.json").read_bytes())["version"]
    target.mkdir()
    for name in PAGES:
        source = ROOT / "site" / name
        if source.resolve() != source or not source.is_file():
            raise ValueError(f"Unexpected source path: {name}")
        data = source.read_bytes()
        if name == "tools/index.html":
            data = render(data.decode(), tools, version).encode()
        out = target / name
        out.parent.mkdir(exist_ok=True)
        with out.open("xb") as file:
            file.write(data)
    print(f"Rendered {len(tools)} operations into {len(PAGES)} public files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, help="new directory for static output")
    build(parser.parse_args().target)
