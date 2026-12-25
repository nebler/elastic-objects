#!/bin/sh
# Makes one subject's folder. usage: setup-subject.sh <A|B|C> <task> <repeat> <parent folder outside the repository>
set -e
here=$(cd "$(dirname "$0")" && pwd); arm=$1 task=$2 n=$3 dir=$4/$arm-$task-$n
[ ! -e "$dir" ] || { echo "$dir exists"; exit 1; }
[ -d "$4/node_modules" ] || cp -R "$here/node_modules" "$4/node_modules"
mkdir -p "$dir/kit" "$dir/history"
cp "$here/specs/$task.md" "$dir/TASK.md"; cp "$here/kits/common/world.ts" "$dir/kit/"; cp "$here/kits/common/log.mjs" "$dir/kit/"
if [ "$arm" = A ]; then
  kit=@kit/plain; cp "$here/kits/plain/plain.ts" "$dir/kit/"; cp "$here/kits/plain/KIT.md" "$dir/KIT.md"
  paths='"@kit/world": ["./kit/world.ts"], "@kit/plain": ["./kit/plain.ts"]'
else
  kit=@kit/elastic; cp "$here/kits/elastic/elastic.ts" "$dir/kit/"; cp "$here/kits/elastic/KIT.md" "$dir/KIT.md"
  mkdir -p "$dir/docs" "$dir/runtime"
  cp -R "$here/../../runtime/src" "$dir/runtime/src"; rm "$dir/runtime/src/do.ts" "$dir/runtime/src/cloudflare.ts"
  cp "$here/../../runtime/README.md" "$here/../../runtime/CONTRACT.md" "$here/../../runtime/examples/ticket-sale.ts" "$here/kits/elastic/CLASSIFYING.md" "$dir/docs/"
  paths='"@kit/world": ["./kit/world.ts"], "@kit/elastic": ["./kit/elastic.ts"], "@rt/*": ["./runtime/src/*"], "@elastic-objects/runtime": ["./runtime/src/index.ts"], "@elastic-objects/runtime/test": ["./runtime/src/testing.ts"]'
fi
sed "s#\"KIT\"#\"$kit\"#" "$here/kits/common/RULES.md" > "$dir/RULES.md"
explore=
if [ "$arm" = C ]; then cp "$here/kits/elastic/EXPLORE.md" "$dir/"; explore=', "explore": "node kit/log.mjs explore tsx explore.ts"'; fi
cat > "$dir/package.json" <<J
{ "private": true, "type": "module", "scripts": { "typecheck": "node kit/log.mjs typecheck tsc --noEmit -p .", "test": "node kit/log.mjs test tsx test.ts"$explore } }
J
cat > "$dir/tsconfig.json" <<J
{ "compilerOptions": { "target": "es2022", "module": "es2022", "moduleResolution": "bundler", "lib": ["es2023"], "types": ["node"], "strict": true, "noUncheckedIndexedAccess": true, "skipLibCheck": true, "noEmit": true, "paths": { $paths } }, "include": ["*.ts", "kit"] }
J
echo "$dir"
