#!/usr/bin/env bash
set -euo pipefail

# Betik nereden çalıştırılırsa çalıştırılsın proje kök dizinine geç
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

ENV_FILE="${1:-.env}"

# Zorunlu değişkenler (sırayla kontrol edilir)
REQUIRED_VARS=(
  "DB_USER"
  "DB_PASSWORD"
  "DB_NAME"
  "JWT_SECRET"
  "PGADMIN_EMAIL"
  "PGADMIN_PASSWORD"
  "CLOUDFLARE_TUNNEL_TOKEN"
)

# İsteğe bağlı ama faydalı değişkenler
OPTIONAL_VARS=(
  "APP_PORT"
)

# .env yoksa oluştur
if [[ ! -f "$ENV_FILE" ]]; then
  echo "Bilgi: '$ENV_FILE' dosyası bulunamadı, oluşturuluyor..."
  touch "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi

# Mevcut anahtar=değer çiftlerini güvenli şekilde oku (kod çalıştırmadan)
declare -A EXISTING_VALS=()
while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
  line="${raw_line#"${raw_line%%[![:space:]]*}"}"
  line="${line%"${line##*[![:space:]]}"}"

  [[ -z "$line" || "${line:0:1}" == "#" ]] && continue
  [[ "$line" == export\ * ]] && line="${line#export }"

  if [[ "$line" == *"="* ]]; then
    key="${line%%=*}"
    val="${line#*=}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"

    if [[ "$val" =~ ^\"(.*)\"$ ]]; then
      val="${BASH_REMATCH[1]}"
    elif [[ "$val" =~ ^\'(.*)\'$ ]]; then
      val="${BASH_REMATCH[1]}"
    fi

    EXISTING_VALS["$key"]="$val"
  fi
done < "$ENV_FILE"

upsert_env_var() {
  local key="$1"
  local val="$2"
  local tmp_file
  tmp_file="$(mktemp)"

  local escaped_val
  escaped_val="${val//\\/\\\\}"
  escaped_val="${escaped_val//\"/\\\"}"
  escaped_val="${escaped_val//\$/\\$}"

  local updated=0
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    local trimmed="${raw_line#"${raw_line%%[![:space:]]*}"}"
    if [[ "$trimmed" =~ ^(export[[:space:]]+)?${key}[[:space:]]*= ]]; then
      printf '%s="%s"\n' "$key" "$escaped_val" >> "$tmp_file"
      updated=1
    else
      printf '%s\n' "$raw_line" >> "$tmp_file"
    fi
  done < "$ENV_FILE"

  if [[ "$updated" -eq 0 ]]; then
    [[ -s "$ENV_FILE" && "$(tail -c 1 "$ENV_FILE" | wc -l)" -eq 0 ]] && printf '\n' >> "$tmp_file"
    printf '%s="%s"\n' "$key" "$escaped_val" >> "$tmp_file"
  fi

  mv "$tmp_file" "$ENV_FILE"
  chmod 600 "$ENV_FILE"
  EXISTING_VALS["$key"]="$val"
}

missing_count=0
for var_name in "${REQUIRED_VARS[@]}"; do
  current_val="${EXISTING_VALS[$var_name]:-}"
  if [[ -z "$current_val" ]]; then
    echo ""
    echo "Eksik veya boş zorunlu değişken: $var_name"
    while true; do
      read -r -p "'$var_name' değerini şimdi tanımlamak ister misiniz? (e/h): " answer
      case "${answer,,}" in
        e|evet|y|yes)
          if [[ "$var_name" == *"PASSWORD"* || "$var_name" == *"SECRET"* || "$var_name" == *"TOKEN"* ]]; then
            read -r -s -p "$var_name değerini girin: " new_val
            echo ""
          else
            read -r -p "$var_name değerini girin: " new_val
          fi

          if [[ -z "$new_val" ]]; then
            echo "Uyarı: Boş değer kaydedilemez. Tekrar deneyin."
            continue
          fi

          upsert_env_var "$var_name" "$new_val"
          echo "Tamam: '$var_name' değeri '$ENV_FILE' dosyasına kaydedildi."
          break
          ;;
        h|hayir|hayır|n|no)
          echo "Atlandı: '$var_name' tanımlanmadı."
          missing_count=$((missing_count + 1))
          break
          ;;
        *)
          echo "Lütfen 'e' veya 'h' girin."
          ;;
      esac
    done
  else
    echo "OK: $var_name tanımlı."
  fi
done

for opt_name in "${OPTIONAL_VARS[@]}"; do
  current_val="${EXISTING_VALS[$opt_name]:-}"
  if [[ -z "$current_val" ]]; then
    echo ""
    read -r -p "İsteğe bağlı '$opt_name' değişkenini tanımlamak ister misiniz? (e/h): " opt_ans
    if [[ "${opt_ans,,}" == "e" || "${opt_ans,,}" == "evet" ]]; then
      read -r -p "$opt_name değerini girin (varsayılan 8080): " opt_val
      opt_val="${opt_val:-8080}"
      upsert_env_var "$opt_name" "$opt_val"
      echo "Tamam: '$opt_name=$opt_val' kaydedildi."
    fi
  fi
done

echo ""
if [[ "$missing_count" -gt 0 ]]; then
  echo "Dikkat: $missing_count adet zorunlu değişken eksik bırakıldı. 'docker compose up' öncesi tamamlanmalıdır."
  exit 1
else
  echo "Tüm zorunlu .env değişkenleri hazır."
  exit 0
fi