import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from pathlib import Path
from unittest.mock import patch
from urllib.error import HTTPError

import check_updates as checker


def request(n):
    return {"gameId": "cyberpunk2077", "files": [
        {"nexusModId": i, "nexusFileId": 1000+i} for i in range(1, n+1)
    ]}


def file(i):
    return dict(fileId=1000+i, name="mod", version="1", date=1700000000+i,
                category="MAIN", groupId=None, sizeInBytes="12345")


def response(batch):
    return {"data": {f"m{i}": [file(i), file(i+500)] for i in batch}}


class UpdateChecks(unittest.TestCase):
    def test_scale_and_offline_default(self):
        req = request(238)
        req["files"].extend(req["files"][:4])
        with patch.object(checker, "fetch", side_effect=response) as fetch:
            plan = checker.check(req)
            self.assertEqual((plan["status"], plan["batchCount"]), ("planned", 30))
            fetch.assert_not_called()
            live = checker.check(req, apply_read=True)
            self.assertEqual(fetch.call_count, 30)
            self.assertEqual([len(c.args[0]) for c in fetch.call_args_list], [8]*29+[6])
        self.assertEqual(live["status"], "complete")
        self.assertEqual(len(live["results"]), 238)
        self.assertEqual(live["results"][-1]["newerUploads"], [file(738)])

    def test_multiple_pairs_missing_current_and_missing_alias(self):
        req = request(3)
        req["files"].append(dict(nexusModId=1, nexusFileId=1501))
        with patch.object(checker, "fetch", return_value={"data": {"m1": [file(1), file(501)], "m2": [file(9)]}}):
            report = checker.check(req, apply_read=True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual([len(r["newerUploads"]) for r in report["results"]], [1, 0])
        self.assertEqual([i["reason"] for i in report["issues"]],
                         ["current_file_missing", "missing_or_invalid_files"])

    def test_total_budget_counts_serialized_rows(self):
        with patch.object(checker, "fetch", side_effect=response), patch.object(checker, "MAX_RESULTS", 500):
            result = checker.check(request(2), apply_read=True)
        self.assertEqual(len(result["results"]), 1)
        self.assertEqual(result["status"], "partial")
        self.assertEqual(result["issues"], [dict(modIds=[2], fileId=1002, reason="result_limit")])

    def test_exhausted_result_budget_stops_future_requests(self):
        with patch.object(checker, "fetch", side_effect=response) as fetch, patch.object(checker, "MAX_RESULTS", 1):
            report = checker.check(request(17), apply_read=True)
        self.assertEqual(fetch.call_count, 1)
        self.assertEqual(report["requestsMade"], 1)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["results"], [])
        self.assertEqual(report["issues"][-1], dict(modIds=list(range(9, 18)), reason="not_requested"))
        self.assertEqual([issue["modIds"] for issue in report["issues"][:-1]], [[i] for i in range(1, 9)])

    def test_missing_size_remains_unknown(self):
        row = dict(file(1), sizeInBytes=None)
        self.assertIsNone(checker.index_files([row])[1001]["sizeInBytes"])

    def test_bad_rows_and_graphql_errors_never_claim_complete(self):
        for rows in [None, [], [file(1), file(1)], [dict(file(1), fileId=True)],
                     [dict(file(1), sizeInBytes=12345)], [dict(file(1), date=None)]]:
            with patch.object(checker, "fetch", return_value={"data": {"m1": rows}}):
                self.assertEqual(checker.check(request(1), apply_read=True)["status"], "partial")
        bad = dict(response([1]), errors=[{"message": "untrusted diagnostic"}])
        with patch.object(checker, "fetch", return_value=bad):
            result = checker.check(request(1), apply_read=True)
        self.assertEqual(result["status"], "partial")
        self.assertNotIn("untrusted", json.dumps(result))
        with self.assertRaises(ValueError):
            checker.decode(b'{"data": {}, "data": {}}')

    def test_reject_invalid_request_before_network(self):
        with patch.object(checker, "fetch") as fetch:
            for req in [request(0), request(501), dict(request(1), gameId="other"),
                        dict(request(1), url="elsewhere")]+[
                            dict(request(1), files=[dict(nexusModId=x, nexusFileId=1)])
                            for x in (True, 1.0, "1", 0, -1, 2**53)]:
                with self.assertRaises(ValueError):
                    checker.check(req, apply_read=True)
            fetch.assert_not_called()

    def test_anonymous_query_and_response_bound(self):
        with patch.object(checker.urllib.request, "build_opener") as build:
            stream = build.return_value.open.return_value.__enter__.return_value
            stream.status = 200
            stream.geturl.return_value = checker.URL
            stream.read.return_value = b"x" * (checker.MAX_RESPONSE + 1)
            with self.assertRaises(ValueError):
                checker.fetch([6795, 7652])
            stream.read.assert_called_once_with(checker.MAX_RESPONSE + 1)
            posted = build.return_value.open.call_args.args[0]
            self.assertEqual(posted.full_url, "https://api.nexusmods.com/v2/graphql")
            self.assertEqual(set(posted.headers), {"Content-type", "User-agent"})
            query = json.loads(posted.data)["query"]
            self.assertNotIn("reportLink", query)
            self.assertIn('m6795:modFiles(modId:"6795",gameId:"3333")', query)
            self.assertIn('m7652:modFiles', query)
            self.assertIsNone(build.call_args.args[1].redirect_request())

    def test_cli_partial_and_rate_limit_stop(self):
        with tempfile.TemporaryDirectory() as root:
            data = Path(root) / "request.json"
            data.write_text(json.dumps(request(238)), encoding="utf-8")
            error = HTTPError(checker.URL, 429, "private detail", {}, None)
            with patch.object(sys, "argv", ["check_updates.py", str(data), "--apply-read", "--report"]), \
                 patch.object(checker, "fetch", side_effect=error) as fetch, redirect_stdout(io.StringIO()) as out:
                self.assertEqual(checker.main(), 2)
                fetch.assert_called_once()
            result = json.loads(out.getvalue())
            self.assertNotIn("private detail", out.getvalue())
            self.assertGreaterEqual(result["report"]["elapsedMs"], 0)
            self.assertEqual(len(result["issues"][-1]["modIds"]), 230)
