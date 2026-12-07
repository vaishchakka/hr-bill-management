"""Fetch the official UHR roster and write a local SQL draft for review."""
import getpass
import json
import os
import re
import tempfile
import time
from urllib.parse import urlencode
from urllib.request import Request, urlopen

token = getpass.getpass("Bot User OAuth Token: ").strip()
channel_id = input("Official #uhr26-27 Channel ID: ").strip()

def slack(method, **params):
    request = Request(
        f"https://slack.com/api/{method}?{urlencode(params)}",
        headers={"Authorization": f"Bearer {token}"},
    )
    with urlopen(request, timeout=20) as response:
        result = json.load(response)
    if not result.get("ok"):
        raise SystemExit(f"{method}: {result.get('error', 'unknown error')}")
    return result

channel = slack("conversations.info", channel=channel_id)["channel"]
if channel["name"] != "uhr26-27":
    raise SystemExit(f"That channel is #{channel['name']}. Use the official #uhr26-27 ID.")

snapshot_time = f"{time.time():.6f}"
member_ids = set()
cursor = ""
while True:
    page = slack("conversations.members", channel=channel_id, limit=200, cursor=cursor)
    member_ids.update(page["members"])
    cursor = page.get("response_metadata", {}).get("next_cursor", "")
    if not cursor:
        break

def sql_string(value):
    return "'" + value.replace("'", "''") + "'"

statements = []
for member_id in sorted(member_ids):
    user = slack("users.info", user=member_id)["user"]
    if user.get("is_bot") or user.get("is_app_user") or user.get("deleted"):
        continue
    profile = user.get("profile") or {}
    email = (profile.get("email") or "").strip().lower()
    if user.get("is_email_confirmed") is not True or not re.fullmatch(r"[^\s@]+@gatech\.edu", email):
        print(f"Review manually: {member_id}")
        continue
    statements.append(
        "select public.sync_slack_roster_member("
        f"{sql_string(member_id)}, {snapshot_time}, {sql_string(email)});"
    )

with tempfile.NamedTemporaryFile(
    mode="w", encoding="utf-8", prefix="uhr-roster-review-", suffix=".sql",
    delete=False,
) as draft:
    draft.write("begin;\n" + "\n".join(statements) + "\ncommit;\n")
    print(f"Review {len(statements)} entries in {os.path.realpath(draft.name)}")
