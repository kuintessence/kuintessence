"""Read site maintenance evidence without copying dispatch payloads or environment variables."""
import json
import os
from pathlib import Path
import pwd
import re
import sqlite3
import subprocess
from urllib.parse import quote

def collect():
    database = Path(os.environ["AGENT_DB_PATH"])
    if not database.is_absolute() or database.is_symlink() or not database.is_file():
        raise ValueError("Unavailable Agent database")
    marker = database.parent.parent / "state-hostname"
    host = None
    if marker.is_file() and not marker.is_symlink() and marker.stat().st_size <= 256:
        name = marker.read_text().strip()
        if re.fullmatch(r"[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}",name):
            host = name
    tables = [
        ("active_remote_jobs","job_id","scheduler_job_id","1"),
        ("job_cleanup_intents","job_id","scheduler_job_id","1"),
        ("inbound_dispatch_pending","job_id","NULL","acked_at IS NULL"),
        ("outbound_job_status","job_id","NULL","1"),
        ("outbound_software_operation_result","operation_id","NULL","1"),
        ("software_executions","operation_id","NULL","result IS NULL"),
        ("queued_operations","id","NULL","1"),
        ("local_jobs","job_id","scheduler_job_id","status NOT IN ('completed','failed','cancelled')"),
        ("local_workflow_runs","run_id","NULL","status NOT IN ('completed','failed','cancelled')"),
    ]
    rows = []
    counts = {}
    db = sqlite3.connect("file:"+quote(str(database))+"?mode=ro",uri=True,timeout=2)
    try:
        db.execute("BEGIN")
        for table, ident, sid, predicate in tables:
            counts[table], = db.execute(f"SELECT COUNT(*) FROM {table} WHERE {predicate}").fetchone()
            for key, number in db.execute(f"SELECT DISTINCT {ident},{sid} FROM {table} WHERE {predicate} ORDER BY {ident} LIMIT 5"):
                number = str(number or "")
                key = str(key)
                rows.append(dict(ledger=table,id=key if re.fullmatch(r"[a-fA-F0-9-]{1,64}",key) else None,
                                 slurm=number if re.fullmatch(r"[0-9]+(?:_[0-9]+)?",number) else None,
                                 schedulerState=None))
    finally:
        db.close()
    ids = {r["slurm"] for r in rows if r["slurm"]}
    pending = any(r["ledger"] == "active_remote_jobs" and not r["slurm"] for r in rows)
    commands = []
    if ids:
        commands.append(["sacct", "-X", "-nP", "--user", pwd.getpwuid(os.getuid()).pw_name, "-j", ",".join(sorted(ids)),
                         "-o", "JobID,State,Comment%1024"])
    if pending:
        commands.append(["squeue", "--me", "--array", "--noheader", "--format=%i|%T|%k"])
    observed = {}
    for command in commands:
        try:
            query = subprocess.run(command, capture_output=True, text=True, timeout=4, check=False)
        except (FileNotFoundError, subprocess.TimeoutExpired):
            continue
        if query.returncode:
            continue
        for line in query.stdout.splitlines():
            parts = line.strip().split("|")
            if len(parts) != 3:
                continue
            number, state, comment = parts
            if not re.fullmatch(r"[0-9]+(?:_[0-9]+)?", number) or not re.fullmatch(r"[A-Z_+]{1,64}", state):
                continue
            identifier = comment.removeprefix("KQ_JOB_ID=") if comment.startswith("KQ_JOB_ID=") else None
            if comment.startswith("KQ_ARRAY=") and "_" in number:
                members = comment[len("KQ_ARRAY="):].split(",")
                index = int(number.split("_")[1])
                identifier = members[index] if index < len(members) else None
            for row in rows:
                if row["id"] != identifier or not identifier:
                    continue
                if row["slurm"] == number or (command[0] == "squeue" and row["slurm"] is None):
                    observed.setdefault((row["id"],row["slurm"]),{})[number] = state
    for row in rows:
        matches = observed.get((row["id"],row["slurm"]),{})
        if len(matches) == 1:
            (row["slurm"],row["schedulerState"]), = matches.items()
    return dict(boundHost=host,counts=counts,records=rows)
if __name__=="__main__":
    print(json.dumps(collect()))
