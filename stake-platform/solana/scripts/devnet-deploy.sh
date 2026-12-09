#!/usr/bin/env bash
# Programı Solana test ağına (devnet) yükler, test USDT oluşturur, token'ı başlatır ve ilk likiditeyi ekler.
# Gerekenler: solana CLI, spl-token, node; programın derlenmiş hali (anchor build) ve
# cüzdanda yaklaşık 4 devnet SOL (https://faucet.solana.com).
#
# Kullanım (solana/ klasöründe):
#   WALLET=~/.config/solana/id.json bash scripts/devnet-deploy.sh
# İsteğe bağlı: SEED_USDT=9900 SEED_MST=100000 SEED_VIRTUAL=4900000 RESERVE_MINT=<var olan test USDT adresi>
# Varsayılanlarla başlangıç fiyatı 0,1 olur ve 500 USDT'lik alım fiyatı yaklaşık %0,1 oynatır.
set -euo pipefail
cd "$(dirname "$0")/.."

WALLET="${WALLET:-$HOME/.config/solana/id.json}"
URL="https://api.devnet.solana.com"
SEED_USDT="${SEED_USDT:-9900}"
SEED_MST="${SEED_MST:-100000}"
SEED_VIRTUAL="${SEED_VIRTUAL:-4900000}"
SO="${SO:-target/deploy/mst_protocol.so}"
PROGRAM_KP="target/deploy/mst_protocol-keypair.json"

for f in "$WALLET" "$SO" "$PROGRAM_KP"; do
  [ -f "$f" ] || { echo "Bulunamadı: $f"; exit 1; }
done
ADMIN=$(solana-keygen pubkey "$WALLET")
PROGRAM_ID=$(solana-keygen pubkey "$PROGRAM_KP")
echo "Cüzdan:  $ADMIN"
echo "Program: $PROGRAM_ID"
solana balance "$ADMIN" -u "$URL"

if solana program show "$PROGRAM_ID" -u "$URL" >/dev/null 2>&1; then
  echo "Program zaten yüklü; güncelleniyor..."
fi
echo "1/4 Program yükleniyor (birkaç dakika sürebilir)..."
solana program deploy "$SO" --program-id "$PROGRAM_KP" -k "$WALLET" -u "$URL" --with-compute-unit-price 10000 --use-rpc

if [ -z "${RESERVE_MINT:-}" ]; then
  echo "2/4 Test USDT oluşturuluyor (6 ondalık)..."
  RESERVE_MINT=$(spl-token create-token --decimals 6 -u "$URL" --fee-payer "$WALLET" --mint-authority "$ADMIN" --output json | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).commandOutput.address))')
  spl-token create-account "$RESERVE_MINT" -u "$URL" --fee-payer "$WALLET" --owner "$ADMIN" >/dev/null
  spl-token mint "$RESERVE_MINT" 1000000 -u "$URL" --fee-payer "$WALLET" --mint-authority "$WALLET" >/dev/null
fi
echo "Test USDT: $RESERVE_MINT"

echo "3/4 Token oluşturuluyor ve ilk likidite ekleniyor..."
ANCHOR_PROVIDER_URL="$URL" ANCHOR_WALLET="$WALLET" RESERVE_MINT="$RESERVE_MINT" SEED_USDT="$SEED_USDT" SEED_MST="$SEED_MST" SEED_VIRTUAL="$SEED_VIRTUAL" \
  npx ts-node -T scripts/init.ts

echo "4/4 Bitti. Sitenin .env dosyasına ekleyin:"
echo "SOLANA_RPC_URL=$URL"
echo "SOLANA_PROGRAM_ID=$PROGRAM_ID"
echo "SOLANA_CLUSTER=devnet"
echo
echo "Bir test cüzdanına test USDT göndermek için:"
echo "  spl-token create-account $RESERVE_MINT --owner <CÜZDAN_ADRESİ> -u devnet --fee-payer $WALLET"
echo "  spl-token mint $RESERVE_MINT 1000 <OLUŞAN_HESAP_ADRESİ> -u devnet --fee-payer $WALLET --mint-authority $WALLET"
