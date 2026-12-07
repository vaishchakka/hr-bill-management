"""Find the seven reviewed UHR managers and draft verified-account admin grants."""
import getpass
import json
import os
import re
import tempfile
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

managers = (
    "Abhinav K. Sharma",
    "Blaise Maddox",
    "Kaleb Whitlow",
    "Kaspar Pajo",
    "Prisha Umashankar",
    "Rohan Mehrotra",
    "Zachery Jackson",
)

def name_key(name):
    return " ".join(name.casefold().replace(".", "").split())

matches = {name_key(name): [] for name in managers}
for member_id in sorted(member_ids):
    user = slack("users.info", user=member_id)["user"]
    if user.get("is_bot") or user.get("is_app_user") or user.get("deleted"):
        continue
    profile = user.get("profile") or {}
    names = {name_key(name) for name in (
        user.get("real_name"), profile.get("real_name"), profile.get("display_name"),
    ) if name}
    for key in names & matches.keys():
        matches[key].append((
            member_id, (profile.get("email") or "").strip().lower(),
            user.get("is_email_confirmed") is True,
        ))

approved = []
for name in managers:
    candidates = matches[name_key(name)]
    if len(candidates) != 1:
        print(f"Review manually: {name} ({len(candidates)} matches)")
        continue
    _, email, confirmed = candidates[0]
    if not confirmed or not re.fullmatch(r"[^\s@]+@gatech\.edu", email):
        print(f"Review manually: {name} (no confirmed GT email)")
        continue
    print(f"{name}: {email}")
    approved.append(email)

if len(approved) != len(managers) or len(set(approved)) != len(managers):
    raise SystemExit("No SQL draft was created. Resolve the missing or ambiguous matches first.")

values = ",\n    ".join(f"({sql_string(email)})" for email in approved)
query = f"""with requested(email) as (
  values
    {values}
), granted as (
  insert into public.house_members (user_id, role)
  select u.id, 'admin'
  from auth.users u join requested r on lower(u.email) = r.email
  where u.email_confirmed_at is not null
  on conflict (user_id) do update set role = excluded.role
  returning user_id
)
select r.email,
       case when g.user_id is not null then 'admin'
            else 'no verified app account' end as result
from requested r
left join auth.users u on lower(u.email) = r.email
left join granted g on g.user_id = u.id
order by r.email;
"""

with tempfile.NamedTemporaryFile(
    mode="w", encoding="utf-8", prefix="uhr-admin-review-", suffix=".sql",
    delete=False,
) as draft:
    draft.write(query)
    print(f"Review the admin grant SQL in {os.path.realpath(draft.name)}")
