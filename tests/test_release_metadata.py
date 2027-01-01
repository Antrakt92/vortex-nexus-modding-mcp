"""Keep release versions, the changelog index and version comparisons aligned."""
from datetime import date
from pathlib import Path
import re
import unittest

ROOT = Path(__file__).resolve().parents[1]
REPOSITORY = 'https://github.com/Antrakt92/vortex-nexus-modding-mcp'
# Published tag history through 0.36.0, available even in a source ZIP.
# The index and its corresponding section could otherwise disappear together.
PUBLISHED_HISTORY = """
v0.36.0 v0.35.0 v0.34.0 v0.33.0 v0.32.1 v0.32.0 v0.31.0 v0.30.0 v0.29.0 v0.28.0 v0.27.0 v0.26.0 v0.25.0 v0.24.0 v0.23.0 v0.22.0 v0.21.1 v0.21.0
v0.20.0 v0.19.0 v0.18.0 v0.17.0 v0.16.0 v0.15.0 v0.14.2 v0.14.1
v0.14.0 v0.13.0 v0.12.0 v0.11.0 v0.10.1 v0.10.0 v0.9.0 v0.8.1
v0.8.0 v0.7.0 v0.6.0 v0.5.0 v0.4.0 v0.3.0 v0.2.0 v0.1.0
recovery-sources-20261025
""".split()


class ReleaseMetadataTests(unittest.TestCase):
    def test_version_matches_latest_dated_release(self):
        version = (ROOT / 'VERSION').read_text(encoding='utf-8').strip()
        self.assertRegex(version, r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$')
        changelog = (ROOT / 'CHANGELOG.md').read_text(encoding='utf-8')
        releases = re.findall(r'^## (\d+\.\d+\.\d+) — (\d{4}-\d{2}-\d{2})$', changelog, re.M)
        self.assertTrue(releases, 'A source release needs a dated changelog entry')
        self.assertEqual(version, releases[0][0], 'VERSION differs from the newest release')
        self.assertEqual(len(releases), len({v for v, _ in releases}), 'Duplicate release version')
        for _, released in releases:
            date.fromisoformat(released)

    def test_changelog_index_and_comparisons_cover_the_full_history(self):
        changelog = (ROOT / 'CHANGELOG.md').read_text(encoding='utf-8')
        headings = list(re.finditer(
            r'^## ([0-9]+\.[0-9]+\.[0-9]+|Recovery sources) — (\d{4}-\d{2}-\d{2})$', changelog, re.M))
        self.assertTrue(headings)
        self.assertEqual(headings[-1][1], 'Recovery sources')
        index = re.findall(
            r'^\| \[([^\]]+)\]\(([^)]+)\) \| ([\d-]+) \| \[[^]\n]+\]\((#[^)]+)\) \|$',
            changelog[:headings[0].start()], re.M)
        self.assertEqual(len(index), len(headings), 'Missing or duplicate release index row')
        tags = ['recovery-sources-20261025' if h[1] == 'Recovery sources' else 'v' + h[1]
                for h in headings]
        self.assertEqual(tags[-len(PUBLISHED_HISTORY):], PUBLISHED_HISTORY)
        for i, heading in enumerate(headings):
            name, published = heading.groups()
            with self.subTest(version=name):
                anchor = '#' + name.lower().replace('.', '').replace(' ', '-') + '--' + published
                self.assertEqual(index[i], (name, f'{REPOSITORY}/releases/tag/{tags[i]}', published, anchor))
                if i + 1 < len(headings):
                    previous = headings[i + 1]
                    section = changelog[heading.end():previous.start()]
                    comparison = f'{REPOSITORY}/compare/{tags[i + 1]}...{tags[i]}'
                    self.assertIn(f']({comparison})', section)
                    self.assertGreaterEqual(date.fromisoformat(published), date.fromisoformat(previous[2]))


if __name__ == '__main__':
    unittest.main()
