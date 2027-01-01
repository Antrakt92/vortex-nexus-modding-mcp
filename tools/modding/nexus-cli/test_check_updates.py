import io
import json
import sys
import tempfile
import unittest
from contextlib import redirect_stdout
from http.client import HTTPResponse
from pathlib import Path
from types import SimpleNamespace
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
    data = {f"m{i}": [dict(file(i), modId=i), dict(file(i+500), modId=str(i))] for i in batch}
    data.update({f"p{i}": {"modId": i, "status": "published"} for i in batch})
    return {"data": data}


def http_reply(payload, *headers):
    head = "\r\n".join(("HTTP/1.1 200 OK", "Connection: close", *headers, "", ""))
    stream = io.BytesIO(head.encode("ascii") + payload)
    reply = HTTPResponse(SimpleNamespace(makefile=lambda *_: stream))
    reply.begin()
    reply.url = checker.URL
    return reply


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
        envelope = response([1, 2, 3])
        envelope["data"]["m2"] = [dict(file(9), modId=2)]
        del envelope["data"]["m3"]
        with patch.object(checker, "fetch", return_value=envelope):
            report = checker.check(req, apply_read=True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual([len(r["newerUploads"]) for r in report["results"]], [1, 0])
        self.assertEqual([i["reason"] for i in report["issues"]],
                         ["current_file_missing", "missing_or_invalid_files"])

    def test_hidden_page_with_main_uploads_does_not_offer_an_update(self):
        envelope = response([1, 2])
        envelope["data"]["p1"]["status"] = "hidden"
        envelope["data"]["p2"]["modId"] = "2"
        req = request(2)
        req["files"].append(dict(nexusModId=1, nexusFileId=1501))
        with patch.object(checker, "fetch", return_value=envelope) as fetch:
            report = checker.check(req, apply_read=True)
            fetch.assert_called_once_with([1, 2])
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["issues"], [dict(modIds=[1], reason="mod_not_published", modStatus="hidden",
                                                 hasValidatedListing=True, downloadAvailability="unknown")])
        self.assertEqual(report["results"], [dict(nexusModId=2, current=file(2), newerUploads=[file(502)],
                                                  modStatus="published", hasValidatedListing=True,
                                                  downloadAvailability="unknown")])

    def test_status_requires_bound_identity_and_known_value(self):
        for page in [None, {}, {"modId": 1}, {"modId": 1, "status": ["published"]},
                     {"modId": 1, "status": "untrusted diagnostic"},
                     *({"modId": value, "status": "published"} for value in (True, 1.0, "01", 2, "2"))]:
            with self.subTest(page=page):
                envelope = response([1])
                envelope["data"]["p1"] = page
                with patch.object(checker, "fetch", return_value=envelope):
                    report = checker.check(request(1), apply_read=True)
                self.assertEqual(report["status"], "partial")
                self.assertEqual(report["results"], [])
                self.assertEqual(report["issues"], [dict(modIds=[1], reason="mod_status_unverified",
                                                         modStatus="unknown", hasValidatedListing=True,
                                                         downloadAvailability="unknown")])

    def test_listing_alone_or_removed_mod_cannot_claim_complete(self):
        removed = {"p1": {"modId": 1, "status": "removed"}}
        for page in [{}, removed]:
            data = {"m1": [dict(file(1), modId=1)], **page}
            with patch.object(checker, "fetch", return_value={"data": data}):
                report = checker.check(request(1), apply_read=True)
            self.assertEqual(report["status"], "partial")
            self.assertEqual(report["results"], [])
        with patch.object(checker, "fetch", return_value={"data": removed}):
            report = checker.check(request(1), apply_read=True)
        self.assertEqual(report["issues"][0]["modStatus"], "removed")
        self.assertFalse(report["issues"][0]["hasValidatedListing"])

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

    def test_wrong_project_file_or_unbound_new_upload_rejects_listing(self):
        for identity in (True, 1.0, None, "01", 2, "2"):
            envelope = response([1, 2])
            envelope["data"]["m1"][1]["modId"] = identity
            with patch.object(checker, "fetch", return_value=envelope):
                report = checker.check(request(2), apply_read=True)
            self.assertEqual(report["status"], "partial")
            self.assertEqual([r["nexusModId"] for r in report["results"]], [2])
            self.assertEqual(report["issues"][0]["reason"], "missing_or_invalid_files")

    def test_missing_size_remains_unknown(self):
        row = dict(file(1), sizeInBytes=None)
        self.assertIsNone(checker.index_files([dict(row, modId=1)], 1)[1001]["sizeInBytes"])

    def test_strict_seconds_exclude_ties_and_reject_mixed_units_per_project(self):
        envelope = response([1, 2, 3])
        rows = envelope["data"]
        rows["m1"][0]["date"] *= 1000  # Would hide the newer upload.
        rows["m2"][1]["date"] = 1600000000000  # Would promote an earlier upload.
        rows["m3"].append(dict(file(903), modId=3, date=file(3)["date"]))
        with patch.object(checker, "fetch", return_value=envelope) as fetch:
            report = checker.check(request(3), apply_read=True)
        fetch.assert_called_once_with([1, 2, 3])
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["issues"], [dict(modIds=[i], reason="missing_or_invalid_files") for i in [1, 2]])
        self.assertEqual([row["nexusModId"] for row in report["results"]], [3])
        self.assertEqual(report["results"][0]["newerUploads"], [file(503)])

    def test_partial_graphql_stream_cannot_claim_complete_listings(self):
        for marker in ({"hasNext": True}, {"hasNext": "false"}, {"pending": [{"path": ["m1"]}]},
                       {"hasNext": False, "completed": [{"id": "1", "errors": [{"message": "untrusted"}]}]},
                       {"hasNext": False, "completed": [{"id": "1"}]},
                       {"hasNext": False, "incremental": [{"path": ["m1"]}]}):
            with self.subTest(marker=marker):
                first = dict(response(range(1, 9)), **marker)
                first["data"]["m1"].pop()  # A fragment can look like zero updates.
                last = dict(response([9]), hasNext=False, completed=[], extensions={"other": "ignored"})
                with patch.object(checker, "fetch", side_effect=[first, last]) as fetch:
                    report = checker.check(request(9), apply_read=True)
                self.assertEqual(fetch.call_count, 2)
                self.assertEqual(report["status"], "partial")
                self.assertEqual(report["issues"], [
                    dict(modIds=list(range(1, 9)), reason="graphql_or_unexpected_response")])
                self.assertEqual([row["nexusModId"] for row in report["results"]], [9])
                self.assertNotIn("untrusted", json.dumps(report))

    def test_conflicting_game_file_ids_withdraw_both_projects_across_batches(self):
        req = request(9)
        req["files"].append(dict(nexusModId=1, nexusFileId=1501))
        first, last = response(range(1, 9)), response([9])
        first["data"]["m1"].append(dict(file(9), modId="1"))
        with patch.object(checker, "fetch", side_effect=[first, last]) as fetch:
            report = checker.check(req, apply_read=True)
        self.assertEqual(fetch.call_count, 2)
        self.assertEqual(report["status"], "partial")
        self.assertEqual(report["issues"], [dict(modIds=[1, 9], reason="conflicting_file_ids")])
        self.assertEqual([row["nexusModId"] for row in report["results"]], list(range(2, 9)))

    def test_unverified_project_does_not_invalidate_another_file_listing(self):
        envelope = response([1, 2, 3])
        envelope["data"]["p1"]["status"] = "hidden"
        envelope["data"]["m1"][0]["fileId"] = 1003
        envelope["data"]["m2"][0]["fileId"] = 1003
        envelope["errors"] = [{"path": ["m2"], "message": "failed"}]
        with patch.object(checker, "fetch", return_value=envelope):
            report = checker.check(request(3), apply_read=True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual([row["nexusModId"] for row in report["results"]], [3])
        self.assertEqual([issue["reason"] for issue in report["issues"]],
                         ["graphql_or_unexpected_response", "mod_not_published"])

    def test_blank_branch_metadata_is_not_a_valid_listing(self):
        envelope = response(range(1, 5))
        for i, key in enumerate(("version", "name", "category"), start=1):
            envelope["data"][f"m{i}"][1][key] = " \t"
        envelope["data"]["m4"][1]["name"] = " optional branch "
        with patch.object(checker, "fetch", return_value=envelope):
            report = checker.check(request(4), apply_read=True)
        self.assertEqual(report["status"], "partial")
        self.assertEqual([row["nexusModId"] for row in report["results"]], [4])
        self.assertEqual(report["results"][0]["newerUploads"][0]["name"], " optional branch ")

    def test_invisible_or_invalid_branch_text_cannot_mask_valid_sibling_projects(self):
        for text in ("\u200b \ufeff", "\u2060", "\ufe0f", "\u0301", "\x00", "v1\ud800", "\udfff", "a\x00b"):
            for key in ("name", "category", "version"):
                with self.subTest(key=key, text=ascii(text)):
                    envelope = response([1, 2])
                    envelope["data"]["m1"][1][key] = text
                    visible = " \u041c\u043e\u0434 \U0001f469\u200d\U0001f4bb "
                    envelope["data"]["m2"][1]["name"] = visible
                    with patch.object(checker, "fetch", return_value=envelope):
                        report = checker.check(request(2), apply_read=True)
                    self.assertEqual(report["status"], "partial")
                    self.assertEqual(report["issues"], [dict(modIds=[1], reason="missing_or_invalid_files")])
                    self.assertEqual([r["nexusModId"] for r in report["results"]], [2])
                    self.assertEqual(report["results"][0]["newerUploads"][0]["name"], visible)

    def test_non_json_numbers_in_an_http_reply_invalidate_only_that_batch(self):
        for invalid in ("NaN", "Infinity", "-Infinity"):
            with self.subTest(invalid=invalid):
                first = json.dumps(response(range(1, 9)))[:-1] + ',"extensions":{"cost":' + invalid + '}}'
                second = json.dumps(response([9]))
                with patch.object(checker.urllib.request, "build_opener") as build:
                    build.return_value.open.side_effect = [http_reply(data.encode()) for data in (first, second)]
                    result = checker.check(request(9), apply_read=True)
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["issues"], [dict(modIds=list(range(1, 9)), reason="invalid_response_or_transport")])
                self.assertEqual([r["nexusModId"] for r in result["results"]], [9])

    def test_errors_are_scoped_to_projects_without_extra_requests(self):
        for paths, failed in [
                ([["p3"]], [3]), ([["m3", 0, "name"], ["p3"], ["p1", "status"]], [1, 3]),
                ([["p2"], ["m9"]], list(range(1, 9))), ([["m1", True]], list(range(1, 9))),
                ([["m1", -1]], list(range(1, 9))), ([[]], list(range(1, 9))),
                ([["p1", "bad"]], list(range(1, 9))), ([[[]]], list(range(1, 9)))]:
            with self.subTest(paths=paths):
                envelope = response(range(1, 9))
                envelope["errors"] = [{"path": path, "message": "untrusted diagnostic"} for path in paths]
                req = request(8)
                req["files"].append(dict(nexusModId=3, nexusFileId=1503))
                with patch.object(checker, "fetch", return_value=envelope) as fetch:
                    result = checker.check(req, apply_read=True)
                fetch.assert_called_once_with(list(range(1, 9)))
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["issues"], [dict(modIds=failed, reason="graphql_or_unexpected_response")])
                self.assertEqual([r["nexusModId"] for r in result["results"]],
                                 [i for i in range(1, 9) if i not in failed])
                self.assertNotIn("untrusted", json.dumps(result))

    def test_nested_graphql_error_path_preserves_other_batches(self):
        middle = list(range(9, 17))
        for path in (["m9", 0, {}], ["m9", 0, ["name"]], ["m9", {}, "name"], ["p9", ["status"]]):
            with self.subTest(path=path):
                invalid = dict(response(middle), errors=[{"path": path, "message": "untrusted diagnostic"}])
                batches = [response(range(1, 9)), invalid, response([17])]
                raw = io.BytesIO(json.dumps(request(17)).encode())
                with patch.object(sys, "argv", ["check_updates.py", "request.json", "--apply-read"]), \
                     patch.object(Path, "open", return_value=raw), redirect_stdout(io.StringIO()) as out, \
                     patch.object(checker, "fetch", side_effect=batches) as fetch:
                    self.assertEqual(checker.main(), 2)
                result = json.loads(out.getvalue())
                self.assertEqual(fetch.call_count, 3)
                self.assertEqual(result["status"], "partial")
                self.assertEqual(result["issues"], [dict(modIds=middle, reason="graphql_or_unexpected_response")])
                self.assertEqual([r["nexusModId"] for r in result["results"]], [*range(1, 9), 17])
                self.assertNotIn("untrusted", out.getvalue())

    def test_bad_rows_and_graphql_errors_never_claim_complete(self):
        for rows in [None, [], [file(1), file(1)], [dict(file(1), fileId=True)],
                     [dict(file(1), sizeInBytes=12345)], [dict(file(1), date=None)]]:
            envelope = response([1])
            envelope["data"]["m1"] = [dict(r, modId=1) for r in rows] if rows else rows
            with patch.object(checker, "fetch", return_value=envelope):
                report = checker.check(request(1), apply_read=True)
                self.assertEqual(report["status"], "partial")
                self.assertEqual(report["issues"][0]["reason"], "missing_or_invalid_files")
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
            self.assertIn('p6795:mod(modId:"6795",gameId:"3333"){modId status}', query)
            self.assertIn('p7652:mod(modId:"7652",gameId:"3333"){modId status}', query)
            self.assertIsNone(build.call_args.args[1].redirect_request())

    def test_partial_http_200_with_valid_json_never_reports_zero_updates(self):
        first = response(range(1, 9))
        first["data"]["m1"].pop()
        payload = json.dumps(first).encode()
        size = len(payload)
        for headers in ((f"content-range: bytes 0-{size-1}/{size+1}",),
                        (f"Content-Length: {size+1}",),
                        (f"Content-Length: {size}", f"content-length: {size+1}"),
                        (f"Content-Length: {size}, {size+1}",),
                        ("Content-Length : 99",), ("Transfer-Encoding : chunked",),
                        ("Transfer-Encoding: gzip", "Transfer-Encoding: chunked"),
                        ("Transfer-Encoding:",), ("Transfer-Encoding: chunked, chunked",),
                        ("Transfer-Encoding: gzip",), (f"Content-Length: +{size}",)):
            with self.subTest(headers=headers), patch.object(checker.urllib.request, "build_opener") as build:
                build.return_value.open.side_effect = [
                    http_reply(payload, *headers), http_reply(json.dumps(response([9])).encode())]
                report = checker.check(request(9), apply_read=True)
                self.assertEqual(report["status"], "partial")
                self.assertEqual(report["issues"], [
                    dict(modIds=list(range(1, 9)), reason="invalid_response_or_transport")])
                self.assertEqual([r["nexusModId"] for r in report["results"]], [9])
                self.assertEqual(build.return_value.open.call_count, 2)

    def test_complete_http_replies_use_bytes_and_allow_unknown_or_repeated_lengths(self):
        envelope = response([1])
        envelope["data"]["m1"][0]["name"] = "Déjà vu"
        payload = json.dumps(envelope, ensure_ascii=False).encode()
        size = len(payload)
        chunked = f"{size:x}\r\n".encode() + payload + b"\r\n0\r\n\r\n"
        for body, headers in ((payload, ()), (payload, (f"Content-Length: {size}",)),
                              (payload, (f"Content-Length: 0{size}", f"content-length: {size}")),
                              (payload, (f"Content-Length: {size}, {size}",)),
                              (chunked, ("Transfer-Encoding: chunked",))):
            with self.subTest(headers=headers), patch.object(checker.urllib.request, "build_opener") as build:
                build.return_value.open.return_value = http_reply(body, *headers)
                self.assertEqual(checker.fetch([1]), envelope)

    def test_http_length_and_transfer_encoding_cannot_both_frame_a_response(self):
        body = json.dumps(response([1])).encode()
        chunked = f"{len(body):x}\r\n".encode() + body + b"\r\n0\r\n\r\n"
        with patch.object(checker.urllib.request, "build_opener") as build:
            build.return_value.open.return_value = http_reply(
                chunked, "Transfer-Encoding: chunked", f"Content-Length: {len(body)}")
            with self.assertRaisesRegex(ValueError, "ambiguous response length"):
                checker.fetch([1])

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
