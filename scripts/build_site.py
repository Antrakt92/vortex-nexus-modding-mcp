"""Build the public Vortex MCP guides from reviewed local inputs. No host access."""
import argparse
from dataclasses import dataclass
from html import escape
import json
from pathlib import Path
import re

from build_mcpb import HOME, TITLE, URL
import site_art
import site_signals

ROOT = Path(__file__).resolve().parents[1]
CATALOG = ROOT / "tools/modding/references/mcp-capabilities.json"
SOURCE = URL + "/blob/main/"
REGISTRY = "https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Antrakt92%2Fvortex-nexus-modding-mcp/versions/latest"
STATIC = ("icon.svg", "style.css", "site.js", "valley.js", "flight.js", "tools/search.js")


@dataclass(frozen=True)
class Page:
    label: str
    title: str
    description: str


# Only these paths, STATIC and the named outputs in assets() are published.
PAGES = {
    "": Page("Home", "Vortex Nexus Modding MCP | Manage Vortex mods with AI",
             "Connect an AI assistant to Vortex Mod Manager. Check mod conflicts, find existing Nexus downloads and review changes before deploying on Windows."),
    "quickstart/": Page("Quick start", "How to install Vortex MCP on Windows | Quick start",
                        "Build the Vortex adapter, connect an MCP client with the Windows MCPB or stdio, then check your profile and conflicts without changing mods."),
    "tools/": Page("Tools", "Vortex MCP tools | Search commands and inputs",
                   "Explore Vortex MCP tools for mods, Nexus downloads, profiles, collections and deployment. Filter by task and see which operations can make changes."),
    "guides/": Page("Guides", "Vortex modding guides | Nexus downloads, conflicts and fixes",
                    "Try read-only prompts for Vortex Mod Manager. Identify the right Nexus or Vortex ID, check file overlaps and investigate pending or interrupted changes."),
    "compare/": Page("Compare", "Which Vortex MCP fits your modding workflow?",
                     "Compare Vortex Nexus Modding MCP, the Vortex UI, general AI chat, Alan Tse’s vortex-mcp and Doodlebot for mod management, updates and testing."),
}

GUIDES = {
    "guides/mod-conflicts/": Page("Mod conflicts", "How to check Vortex mod conflicts",
                                  "Two mods share a file but Vortex reports zero unresolved conflicts. Check the active profile, staged files and rules before choosing a winner."),
    "guides/collection-downloads/": Page("Collection files", "Find existing Nexus downloads for a collection",
                                         "Match Nexus mod and file IDs to existing Vortex downloads. Review duplicates, renamed archives and incomplete results before downloading again."),
    "guides/deployment-pending/": Page("Deployment", "Why does Vortex say deployment is pending?",
                                       "Vortex can be idle and still need deployment. Learn which fields show saved changes and which show session activity after switching mod versions."),
    "guides/operation-timeout/": Page("Recovery", "Did Vortex finish after an MCP timeout?",
                                      "Check the original request receipt, distinguish a completed install from an uncertain result and review untouched steps after a connection loss."),
    "guides/tracked-zip/": Page("Installation", "Install a downloaded Nexus ZIP in Vortex",
                                "Check an existing Cyberpunk 2077 download and plan a disabled install without another import. See why installSupported can still say false."),
    "guides/mod-updates/": Page("Mod updates", "Check Vortex profiles before updating a mod",
                                "Find out which profiles, collections and downloads still depend on an installed mod version before you update it in Vortex Mod Manager."),
}

ICONS = {
    "arrow": "M4 12h16m-7-7 7 7-7 7",
    "up": "M6 18 18 6M6 6h12v12",
    "grid": "M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z",
    "box": "m12 2 9 5v10l-9 5-9-5V7zM3 7l9 5 9-5m-9 5v10M7.5 4.5l9 5",
    "branch": "M6 8a3 3 0 1 1 0-6 3 3 0 0 1 0 6Zm12 0a3 3 0 1 1 0-6 3 3 0 0 1 0 6ZM6 16a3 3 0 1 1 0 6 3 3 0 0 1 0-6ZM6 8v8M18 8v1q0 4-6 4t-6 3",
    "clock": "M21.5 12a9.5 9.5 0 1 1-19 0 9.5 9.5 0 0 1 19 0ZM12 6v6l4 2",
    "scan": "M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M7 12l3 3 6-7",
    "github": "M9 21v-3q-4 1-5-2l-1-1m12 6v-3q0-2-1-2 7-1 7-7 0-2-2-4l.2-3-4 1.6Q12 3 9 3.6L5 2l.2 3Q3 7 3 9q0 6 7 7-1 0-1 2",
}


def icon(name):
    return ('<svg aria-hidden="true" viewBox="0 0 24 24" width="20" height="20" fill="none" '
            'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
            f'<path d="{ICONS[name]}"/></svg>')


def read(path):
    source = ROOT / "site" / path
    if source.resolve() != source or not source.is_file():
        raise ValueError(f"Unexpected source path: {path}")
    return source.read_bytes()


def fill(text, values):
    return re.sub(r"%%([a-z-]+)%%", lambda m: values[m[1]], text)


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


def guide_list(root):
    rows = []
    for path, guide in GUIDES.items():
        rows.append(f'<a href="{root}{path}" data-guide="{path.split("/")[1]}"><span class="mono">{guide.label}</span>'
                    f'<h3>{guide.title}</h3>{icon("up")}<p>{guide.description}</p></a>')
    return '<div class="guide-list">' + "".join(rows) + '</div>'


def metadata(path, page, title, version, parents):
    kind = "TechArticle" if path in GUIDES or path == "quickstart/" else "WebPage"
    entry = {"@type": kind, "url": HOME + path, "name": title, "description": page.description,
             "inLanguage": "en", "image": HOME + "preview.png", "isPartOf": {"@id": HOME + "#site"}}
    graph = [{"@type": "WebSite", "@id": HOME + "#site", "name": TITLE, "url": HOME}, entry]
    if not path:
        entry["mainEntity"] = {
            "@type": "SoftwareSourceCode", "name": TITLE, "url": HOME,
            "codeRepository": URL, "license": URL + "/blob/main/LICENSE",
            "version": version, "runtimePlatform": "Windows, Node.js 24",
        }
    else:
        trail = [*parents, (path, page)]
        graph.append({"@type": "BreadcrumbList", "itemListElement": [
            {"@type": "ListItem", "position": i, "name": node.label, "item": HOME + slug}
            for i, (slug, node) in enumerate(trail, 1)
        ]})
    return json.dumps({"@context": "https://schema.org", "@graph": graph},
                      ensure_ascii=False, separators=(",", ":")).replace("<", "\\u003c")


def page_html(template, path, page, tools, version):
    root = "../" * path.count("/") or "./"
    title = page.title + (" | Vortex MCP" if path in GUIDES else "")
    links = []
    for slug, node in PAGES.items():
        if slug:
            current = (' aria-current="page"' if path == slug else
                       ' aria-current="true"' if path.startswith(slug) else '')
            links.append(f'<a href="{root}{slug}"{current}>{node.label}</a>')
    crumbs = ""
    parents = []
    if path:
        parents.append(("", PAGES[""]))
        if path in GUIDES:
            parents.append(("guides/", PAGES["guides/"]))
        trail = "".join(f'<a href="{root}{slug}">{node.label}</a>' for slug, node in parents)
        crumbs = (f'<nav class="wrap crumbs" aria-label="Breadcrumb">{trail}'
                  f'<span aria-current="page">{page.label}</span></nav>')

    body = read(path + "index.html").decode()
    if path in GUIDES:
        body = (f'<article class="wrap guide"><p class="kicker">Field guide · {page.label}</p>'
                f'<h1>{page.title}</h1>\n{body}'
                '<div class="actions"><a href="../">All guides</a>'
                '<a href="../../quickstart/">Connect Vortex MCP %%icon-arrow%%</a></div></article>')
    values = {
        "title": escape(title), "description": escape(page.description), "root": root, "base": HOME,
        "canonical": HOME + path, "github": URL, "docs": f"{URL}/blob/v{version}/docs/",
        "release": f"{URL}/releases/tag/v{version}", "version": version, "registry": REGISTRY,
        "count": str(len(tools)), "reads": str(sum(t["annotations"]["readOnlyHint"] for t in tools)),
        "ogtype": "article" if path in GUIDES or path == "quickstart/" else "website",
        "navigation": "".join(links), "crumbs": crumbs, "guide-list": guide_list(root),
        "jsonld": metadata(path, page, title, version, parents),
        "preload": "" if path else '<link rel="preload" as="image" href="landscape.png">',
        **{"icon-" + key: icon(key) for key in ICONS},
    }
    guide_keys = [guide.split("/")[1] for guide in GUIDES]
    if path:
        # On phones keep the live result chart next to the filter controls.
        art = site_signals.illustration(path, tools, guide_keys)
        if path == "tools/":
            body = body.replace("%%tool-chart%%", art)
        else:
            body = body.replace("</h1>", "</h1>" + art, 1)
    else:
        values["overview-flow"] = site_signals.figure("collection-downloads")
        values["examples-flow"] = site_signals.reel([*guide_keys, "review"])
    body = fill(body, values)
    if path == "tools/":
        body = render(body, tools, version)
    return fill(template, {**values, "body": body})


def assets():
    tools = json.loads(CATALOG.read_bytes())["tools"]
    server = json.loads((ROOT / "server.json").read_bytes())
    version = server["version"]
    if (server["websiteUrl"] != HOME or server["repository"]["url"] != URL
            or not re.fullmatch(r"\d+\.\d+\.\d+", version)):
        raise ValueError("Check the public URLs and release version")
    files = {path: read(path) for path in STATIC}
    template = read("template.html").decode()
    urls = []
    for path, page in (PAGES | GUIDES).items():
        urls.append(f"  <url><loc>{HOME}{path}</loc></url>")
        files[path + "index.html"] = page_html(template, path, page, tools, version).encode()
    files["sitemap.xml"] = fill(read("sitemap.xml").decode(), {"urls": "\n".join(urls)}).encode()
    files["llms.txt"] = read("llms.txt")
    planes = []
    landscape = site_art.landscape(planes)
    files["planes.png"] = site_art.png(planes, alpha=True)
    files["landscape.png"] = site_art.png(landscape)
    files["preview.png"] = site_art.social_card(landscape)
    return files


def build(target):
    target.mkdir()
    files = assets()
    for name, data in files.items():
        out = target / name
        out.parent.mkdir(parents=True, exist_ok=True)
        with out.open("xb") as file:
            file.write(data)
    print(f"Rendered {len(PAGES) + len(GUIDES)} pages in {len(files)} public files")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("target", type=Path, help="new directory for static output")
    build(parser.parse_args().target)
