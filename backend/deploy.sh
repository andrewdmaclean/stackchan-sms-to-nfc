#!/usr/bin/env bash
# Deploy the event claim backend with the Twilio CLI's active profile (no credential files are read).
# Creates once, then reuses: Serverless Service "stackchan-event", a Sync Service with the event_requests,
# event_claim_tokens and event_stats (cards per day) maps, and the robot's device token. Points only the number's SMS webhook at /sms; its voice
# webhook is unchanged. Secrets stay in .deploy/event/.env (git-ignored). Undo everything: npm run remove
# Usage: npm run deploy -- +15555550100   (your Twilio number)
# Writes robot/config.js for this backend (scripts/robot-config.cjs), builds Twill's software (the MOD) and hosts it
# with an install page at https://<domain>/install, behind a staff password.
set -euo pipefail
cd "$(dirname "$0")/.."
PHONE=${1:?Usage: npm run deploy -- +1YOURNUMBER   (the Twilio number guests will text)}
D=.deploy/event; SRC=backend
json() { node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const j=JSON.parse(s);const x=Array.isArray(j)?j[0]:j;process.stdout.write(x?String(x[process.argv[1]]??""):"")})' "$1"; }
random() { node -e 'process.stdout.write(require("crypto").randomBytes(24).toString("base64url"))'; }
has() { grep -q "^$1=" "$D/.env"; }
val() { grep "^$1=" "$D/.env" | cut -d= -f2-; }

mkdir -p "$D"; touch "$D/.env"; chmod 600 "$D/.env"
# WhatsApp uses its own sender webhook, even when it shares the SMS number. Check registration before
# changing live resources, and keep its original webhook so remove.sh can restore it.
WHATSAPP_SID=""
if has EVENT_WHATSAPP_NUMBER && [ -n "$(val EVENT_WHATSAPP_NUMBER)" ]; then
  WHATSAPP_NUMBER=$(val EVENT_WHATSAPP_NUMBER)
  twilio api:messaging:v2:channels:senders:list --channel whatsapp --limit 1000 -o json \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const n=process.argv[1].replace(/^whatsapp:/,"");const sender=JSON.parse(s).find(x=>x.senderId===`whatsapp:${n}`);if(!sender||sender.status!=="ONLINE"){console.error(`Enable WhatsApp for ${n} before deploying.`);process.exit(1)}console.log(JSON.stringify({sid:sender.sid,number:n,webhook:sender.webhook}))})' "$WHATSAPP_NUMBER" > "$D/whatsapp-current.json"
  WHATSAPP_SID=$(node -e 'console.log(require("./"+process.argv[1]).sid)' "$D/whatsapp-current.json")
  if [ -f "$D/whatsapp-before.json" ]; then
    [ "$WHATSAPP_SID" = "$(node -e 'console.log(require("./"+process.argv[1]).sid)' "$D/whatsapp-before.json")" ] \
      || { echo "A different WhatsApp sender was previously configured; restore it with npm run remove first."; exit 1; }
  else
    cp "$D/whatsapp-current.json" "$D/whatsapp-before.json"
  fi
fi
NUMBER_SID=$(twilio api:core:incoming-phone-numbers:list --phone-number "$PHONE" -o json | json sid)
[ -n "$NUMBER_SID" ] || { echo "$PHONE is not a number on this account"; exit 1; }
# What the number's SMS pointed at before, so remove.sh can put it back.
if [ ! -f "$D/number-before.json" ]; then
  twilio api:core:incoming-phone-numbers:fetch --sid "$NUMBER_SID" -o json \
    | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const n=JSON.parse(s)[0];console.log(JSON.stringify({sid:n.sid,smsUrl:n.smsUrl||"",smsMethod:n.smsMethod||"POST",smsApplicationSid:n.smsApplicationSid||""}))})' > "$D/number-before.json"
fi
if ! has SYNC_SERVICE_SID; then
  echo "Creating Sync Service…"
  echo "SYNC_SERVICE_SID=$(twilio api:sync:v1:services:create --friendly-name stackchan-event -o json | json sid)" >> "$D/.env"
fi
SYNC=$(val SYNC_SERVICE_SID)
for MAP in event_requests event_claim_tokens event_stats event_booth event_feed event_staff_auth; do
  twilio api:sync:v1:services:maps:fetch --service-sid "$SYNC" --sid "$MAP" > /dev/null 2>&1 \
    || twilio api:sync:v1:services:maps:create --service-sid "$SYNC" --unique-name "$MAP" > /dev/null
done
has EVENT_DEVICE_TOKEN || echo "EVENT_DEVICE_TOKEN=$(random)" >> "$D/.env"
has EVENT_PAIR_SECRET || echo "EVENT_PAIR_SECRET=$(random)" >> "$D/.env"
has EVENT_STAFF_PASSWORD || echo "EVENT_STAFF_PASSWORD=$(random | cut -c1-12)" >> "$D/.env" # sign-in for /install
has EVENT_TIMEZONE || echo "EVENT_TIMEZONE=America/Vancouver" >> "$D/.env" # which day a card counts toward
has EVENT_MMS || echo "EVENT_MMS=on" >> "$D/.env" # send the QR as an MMS picture; off = link only
has EVENT_THANK_YOU_SMS || echo "EVENT_THANK_YOU_SMS=on" >> "$D/.env" # set to off to stop thank-you texts
has EVENT_TWILIO_NUMBER || echo "EVENT_TWILIO_NUMBER=$PHONE" >> "$D/.env"
[ "$(val EVENT_TWILIO_NUMBER)" = "$PHONE" ] || { echo "$D/.env is set up for $(val EVENT_TWILIO_NUMBER); run npm run remove first"; exit 1; }

echo "Building…"
rm -rf "$D/functions" "$D/assets"; mkdir -p "$D/functions"
cp -R "$SRC/functions/." "$D/functions/"
cp "$SRC/store.cjs" "$D/functions/store.private.js"
cp "$SRC/handlers.cjs" "$D/functions/event.private.js"
cp "$SRC/booth.cjs" "$D/functions/booth.private.js"
cat > "$D/package.json" <<'JSON'
{ "name": "stackchan-event", "private": true, "dependencies": { "@twilio/runtime-handler": "2.1.2", "qrcode": "1.5.4" } }
JSON

deploy() {
  echo "Deploying…"
  twilio serverless:deploy --cwd "$D" --service-name stackchan-event --runtime node24 --production > "$D/deploy.log" 2>&1 || { tail -20 "$D/deploy.log"; exit 1; }
  SID=$(node -e 'const j=JSON.parse(require("fs").readFileSync(process.argv[1],"utf8"));console.log(Object.values(j)[0].serviceSid)' "$D/.twiliodeployinfo")
  DOMAIN=$(twilio api:serverless:v1:services:environments:list --service-sid "$SID" -o json | json domainName)
  echo "{\"serviceSid\":\"$SID\",\"domain\":\"$DOMAIN\",\"phone\":\"$PHONE\"}" > "$D/service.json"
}
# The robot's software is built for this service's domain, which the first deploy creates.
[ -f "$D/service.json" ] || deploy
node scripts/robot-config.cjs
node scripts/build-robot.cjs
# The install page's scripts are public; the MOD holds the device token, so it is private (served by /install/mod).
mkdir -p "$D/assets"; cp -R "$SRC/assets/." "$D/assets/"
cp .artifacts/sms-to-nfc.xsa "$D/assets/sms-to-nfc.private.xsa"
deploy
twilio api:core:incoming-phone-numbers:update --sid "$NUMBER_SID" --sms-url "https://$DOMAIN/sms" --sms-method POST > /dev/null
N=$(twilio api:core:incoming-phone-numbers:fetch --sid "$NUMBER_SID" -o json)
[ -z "$(echo "$N" | json smsApplicationSid)" ] || echo "Note: $PHONE has an SMS app set, which wins over its SMS URL."
if [ -n "$WHATSAPP_SID" ]; then
  WEBHOOK=$(node -e 'const w=require("./"+process.argv[1]).webhook||{};const out=Object.fromEntries(Object.entries(w).filter(([,v])=>v!==null).map(([k,v])=>[k.replace(/[A-Z]/g,c=>"_"+c.toLowerCase()),v]));out.callback_url=`https://${process.argv[2]}/sms`;out.callback_method="POST";console.log(JSON.stringify(out))' "$D/whatsapp-current.json" "$DOMAIN")
  twilio api:messaging:v2:channels:senders:update --sid "$WHATSAPP_SID" --webhook "$WEBHOOK" > /dev/null
  echo "WhatsApp to $WHATSAPP_NUMBER now gets a claim QR too."
fi
cat <<DONE

Backend live: https://$DOMAIN
Visitors can text their website to $PHONE and follow the reply for the configured flow.
Manage visitors: https://$DOMAIN/admin
Set up Twill in Chrome: https://$DOMAIN/install
The staff password is stored in .deploy/event/.env (EVENT_STAFF_PASSWORD).
DONE
