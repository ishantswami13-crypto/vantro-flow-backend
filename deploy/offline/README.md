# Halvor on one Linux machine, with no internet

Halvor's app, API and database in one container that has no network. A second, small container lets browsers in. Nothing calls out: no AI model, no email, no analytics, no fonts or scripts from other sites.

This is the lender pilot: the model inventory, risk tiers, reviews, validations and their written reports, findings, incidents, changes, performance checks, tests against a second score, counts of decisions against a model, fairness tests, vendors, the readiness check and the full review with its reports and Board slides, the team and its rights, the RBI gap tracker, a starting list of common models, import from Halvor's template or your own Excel list, the Board report, a summary for investors and partners, an approval paper and a Word document for each model, what changed between two dates, review dates as a calendar file, a copy of everything and its deletion, and each person's profile, password and sign-in code. The rest of Halvor needs the internet or a hosted AI model and is not in it.

Two parts of the model inventory are off here because they connect to another computer: sending a model's calls through Halvor, and the AI helper that drafts reports and reads documents. Switching a model off in Halvor therefore records the decision, and your team stops the model itself. Reports are written by hand.

## What the machine needs

- 64-bit Intel or AMD Linux with Docker Engine 24 or later and the Compose plugin
- 2 CPU cores, 4 GB of memory and 20 GB of disk
- The right time, within about 30 seconds, if people use the sign-in code. A machine with no internet drifts, so point it at a time server in your own network
- Disk encryption, if your policy asks for it. Halvor does not encrypt its own files or backups.

## Install

Copy the folder across, then in that folder:

```bash
sha256sum -c SHA256SUMS
docker load -i halvor-offline-*.tar.gz
docker compose up -d --wait
docker compose exec halvor halvor create-user --email you@company.in --company "Company name"
```

Open <http://localhost:8080> on that machine.

## Add more people

The first account owns the inventory. Give everyone else their own, so the history shows who did what:

1. Run `halvor create-user` again, as above, with their email and the same company name.
2. The owner opens **Team and security**, adds that email, chooses what they may do, and gives them the code. Halvor sends no email.
3. They sign in, open the same page and enter the code. Halvor asks them for a password of their own first.

An account that has not joined a team sees only its own, empty inventory.

Each person can also turn on a **sign-in code** in **Team and security**: after the password, Halvor asks for 6 digits from an authenticator app on their phone. The app needs no internet, only the right time. An Admin can make the code a rule for the whole team. Everyone gets ten recovery codes for a lost phone.

To look around first, open the **demo lender** under Settings in the menu on the left. It is made up, kept apart from the real inventory, and deleted when you leave it.

## Let other people open it

Halvor answers only on its own machine until you say otherwise, because passwords should not cross a network unencrypted. Put your certificate in `tls/tls.crt` and its key in `tls/tls.key`, let user id 999 read them (`chown 999 tls/tls.key && chmod 400 tls/tls.key`), and create a file called `.env` here:

```
HALVOR_HTTPS=true
HALVOR_BIND=0.0.0.0
HALVOR_PORT=443
```

Without the certificate and `HALVOR_HTTPS=true`, Halvor refuses to open to the network. Then run `docker compose up -d`. Limit who can reach the port with your own firewall.

## Prove it is offline

```bash
docker compose exec halvor halvor check
```

It checks that the container has no network interface, that outside addresses cannot be reached, that Halvor refuses outside connections by itself, and that the image has no email-sending code. If Halvor ever tries to connect outside, the log shows `[offline] refused outbound connection to …`.

What keeps it offline:

1. The container with your data has `network_mode: none`.
2. Every Halvor process refuses any connection that is not to its own machine.
3. Pages tell the browser to load nothing from other sites.
4. Provider keys and feature flags set on the container are ignored.

The gateway container does have a network, so that browsers can reach it. It holds no data or keys, and connections it starts get no answer because its network does no address translation. It can still reach the machine it runs on. Block its outbound traffic in your firewall as well if your policy asks for that.

## Look after it

| To do | Command |
| --- | --- |
| Reset a password | `docker compose exec halvor halvor reset-password --email you@company.in` |
| Let in someone who lost both their phone and their recovery codes | `docker compose exec halvor halvor turn-off-code --email you@company.in`, after making sure it is really them |
| List accounts | `docker compose exec halvor halvor list-users` |
| Back up | `docker compose exec -T halvor halvor backup > halvor-$(date +%F).dump` |
| Restore | `docker compose exec -T halvor halvor restore < halvor-2027-01-06.dump`, then `docker compose restart halvor` |
| See the daily backups | `docker compose exec halvor halvor backups` |
| Go back to a daily backup | `docker compose exec halvor halvor restore --from halvor-2027-01-06-021033.dump`, then `docker compose restart halvor` |
| See the log of all parts | `docker compose logs` |
| List the npm packages inside, with versions and licences (CycloneDX) | `docker compose exec halvor cat /app/backend/parts.json`, and `/app/frontend/parts.json` for the screens |
| List the rest: PostgreSQL, Debian and Node | `docker compose exec halvor dpkg -l`, and `docker compose exec halvor node --version` |
| Stop | `docker compose down` |

Changing or resetting a password signs that person out everywhere else within 15 seconds. A session lasts up to 12 hours, on the server too. Both commands leave a line in the sign-in log on the Team page. After `create-user` for a second person, or `reset-password`, that person chooses their own password before the inventory opens. Add `--own` when you reset your own.

Passwords need 12 characters, and Halvor refuses common words and the name of the company. An Admin sees every sign-in, wrong password and downloaded proof file under **Team and security**. The address on each line is the one that reached the gateway: on some Docker set-ups that is Docker's own, so keep the log of your network next to it if you need the computer.

**Once a day** Halvor makes a backup by itself, puts it back into an empty database and compares the number of rows in every table. It keeps the last 7 that passed, and the newest of each of the last 5 weeks and 12 months. Settings shows when that last worked, and an Admin can ask for one there. These copies are on the same disk as the data, so they do not help when that disk is lost: also use **Back up** and keep that file somewhere else.

A restore replaces everything in Halvor. If the file is damaged or incomplete, the current data stays as it was. If it was the wrong file, what was there before is kept as `before-restore-…dump` among the daily backups (the last 3), so `halvor restore --from` brings it back. Afterwards, **Check the record** under Team and security shows whether the history is intact.

**On another machine**, a restored backup lets people sign in with their password and a recovery code, but not with a code from their app: the key that opens those is in `secrets.json`, which is not in the backup. The key that signs reports is in that file too: without it the new machine signs with another key, so give the new key to whoever checks your reports. Reports from before still pass their check with the old key, which each of them holds. To keep the app codes and the signing key, save that file once, after the first start, and store it as carefully as a password and apart from the backups:

```bash
(umask 077; docker compose exec -T halvor cat /data/secrets.json > halvor-secrets.json)
```

On the new machine, put it in place before Halvor starts there for the first time, then start and restore as above:

```bash
docker compose run --rm --no-deps -T --entrypoint sh halvor -c 'umask 077; test ! -e /data/secrets.json && cat > /data/secrets.json' < halvor-secrets.json
```

Without the file, use `turn-off-code` for each person who has no recovery code. They can turn the code on again afterwards.

**`docker compose down -v` deletes all data.** Leave out `-v`.

**Update:** back up, `docker load` the new file, then `docker compose up -d`. The database is updated on start. To go back, load the old file and restore the backup.

## Build the image

On a machine with internet, Docker with buildx, Node, and both repositories side by side:

```bash
deploy/offline/build.sh            # or: build.sh /path/to/vantro-flow-frontend
```

It builds from the last commit in each repository and writes everything above to `dist-offline/`.

`stubs/` holds the versions of two files that replace Halvor's email code in the image. If you add another file that sends email, remove it in the `Dockerfile` too; `halvor check` looks for the known providers only.

## On one Windows PC, without Docker

`windows/install.ps1` builds the same thing as its own WSL 2 machine, for one person's PC. It needs the internet while it installs, about 5 GB of free disk space, and a commit of each repository. Unlike the container, that machine has a network; Halvor's own code still refuses outside connections. Its database is as this file describes, and `wsl --unregister Halvor` deletes it. The Desktop shortcut opens Halvor in its own window, where the first account is made; that only works on such a PC (`HALVOR_ONE_PC`), never on a server. Beside it are three files to double-click: **Back up Halvor**, **Restore Halvor** (it also takes a backup file dropped on it) and **Reset password**. The keys described under "On another machine" are saved there with `wsl -d Halvor -u postgres --cd / -- cat /data/secrets.json`.
