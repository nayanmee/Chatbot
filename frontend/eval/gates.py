"""Read JUnit and unittest outcomes, including skipped or missing tests."""
import io
import json
import sys
import unittest
from xml.etree import ElementTree

if sys.argv[1] == "java":
    cases = {}
    for test in ElementTree.parse(sys.argv[2]).iter("testcase"):
        failure = next((n for n in test if n.tag in ("failure", "error", "skipped")), None)
        cases[test.get("name")] = ["PASS", ""] if failure is None else [
            "BLOCKED" if failure.tag == "skipped" else "FAIL", failure.get("message", failure.tag)[:500]]
else:
    class Recorder(unittest.TextTestResult):
        def addSuccess(self, test):
            super().addSuccess(test)
            cases[test.id().split(".")[-1]] = ["PASS", ""]

    cases = {}
    sys.path.insert(0, ".")
    suite = unittest.defaultTestLoader.discover("tests")
    result = unittest.TextTestRunner(stream=io.StringIO(), resultclass=Recorder).run(suite)
    for test, reason in result.errors + result.failures + result.skipped:
        cases[test.id().split(".")[-1]] = [
            "BLOCKED" if (test, reason) in result.skipped else "FAIL", reason[-500:]]
print(json.dumps(cases))
