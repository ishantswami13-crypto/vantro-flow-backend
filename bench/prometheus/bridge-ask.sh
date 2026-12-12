#!/bin/bash
# usage: bridge-ask.sh <dir> N TASK --list   |   bridge-ask.sh <dir> N TASK tool 'json-args'
D=$1; N=$(printf "%03d" $((10#$2))); T=$3
if [ "$4" = "--list" ]; then echo "{\"task\":$T,\"list\":true}" > $D/q/$N.json; else
  node -e "const a=process.argv[3]||'{}';let j;try{j=JSON.parse(a)}catch{j={__invalid_json:a}};require('fs').writeFileSync(process.argv[1],JSON.stringify({task:Number(process.argv[4]),tool:process.argv[2],args:j}))" $D/q/$N.json "$4" "$5" $T; fi
for i in $(seq 1 300); do [ -f $D/q/$N.out.json ] && break; sleep 0.1; done
head -c 30000 $D/q/$N.out.json; echo
