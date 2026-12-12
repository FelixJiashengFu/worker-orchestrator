#!/usr/bin/env python3
"""Offline fixed-data cross-check for test/live-calibration.ts. No model calls."""

import json
import re
import sys
from fractions import Fraction

# The Rust handoff includes one JSON line per parent after the instructions.
# Read only the leading concentration so a later, corrected-looking number
# cannot conceal a wrong first answer. Never eval model output or run a command.
ANSWER = re.compile(r"\s*([0-9]{1,4}\.[0-9]{6,16})[ \t]+mg/L\b")
TOLERANCE = Fraction(1, 1_000_000)


def reference():
    ys = [Fraction(y, 100) for y in (2, 21, 43, 60)]
    xs = range(len(ys))
    mean_x = Fraction(sum(xs), len(ys))
    mean_y = sum(ys) / len(ys)
    slope = sum((i - mean_x) * (ys[i] - mean_y) for i in xs) / sum(
        (i - mean_x) ** 2 for i in xs
    )
    intercept = mean_y - slope * mean_x
    original = 5 * (Fraction(32, 100) - intercept) / slope
    return intercept, slope, original


def check(prompt, expected):
    _, marker, payload = prompt.partition("\nUpstream snapshots are included.")
    if not marker:
        return False
    pending = {"centered", "normal"}
    for line in payload.split("\n")[1:]:
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict) or not isinstance(row.get("report"), str):
            return False
        task = row.get("id")
        if not isinstance(task, str) or task not in pending:
            return False
        pending.remove(task)
        match = ANSWER.match(row["report"])
        if not match or abs(Fraction(match[1]) - expected) >= TOLERANCE:
            return False
    return not pending


def main():
    intercept, slope, original = reference()
    try:
        prompt = sys.stdin.buffer.read(131073)
        passed = len(prompt) <= 131072 and check(prompt.decode("utf-8"), original)
    except (ValueError, RecursionError):
        passed = False
    if not passed:
        print("Missing, duplicate, malformed or out-of-tolerance estimate.", file=sys.stderr)
        return 1
    print(f"Both pass: intercept = {intercept} slope = {slope} original = {original} mg/L")
    return 0


if __name__ == "__main__":
    sys.exit(main())
