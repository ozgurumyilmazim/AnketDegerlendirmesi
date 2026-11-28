#!/usr/bin/env bash
set -euo pipefail

# Betik nereden çalıştırılırsa çalıştırılsın proje kök dizinine geç
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

ENV_FILE=".env"
UPDATE_EXISTING=0

for arg in "$@"; do
  case "$arg" in
    --update|-u)
      UPDATE_EXISTING=1
      ;;
    --env-file=*)
      ENV_FILE="${arg#*=}"
      ;;
  esac
done

# Temel zorunlu değişkenler
REQUIRED_VARS=(
  "DB_USER"
  "DB_PASSWORD"
  "DB_NAME"
  "JWT_SECRET"
  "PGADMIN_EMAIL"
  "PGADMIN_PASSWORD"
  "CLOUDFLARE_TUNNEL_TOKEN"
)

# İsteğe bağlı değişkenler
OPTIONAL_VARS=(
  "APP_PORT"
)

# .env.example varsa oradaki yeni anahtarları da otomatik listeye ekle
if [[ -f ".env.example" ]]; then
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "${line:0:1}" == "#" || "$line" != *"="* ]] && continue
    [[ "$line" == export\ * ]] && line="${line#export }"
    key="${line%%=*}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" ]] && continue

    already_in_list=0
    for item in "${REQUIRED_VARS[@]}" "${OPTIONAL_VARS[@]}"; do
      if [[ "$item" == "$key" ]]; then
        already_in_list=1
        break
      fi
    done
    if [[ "$already_in_list" -eq 0 ]]; then
      REQUIRED_VARS+=("$key")
    fi
  done < ".env.example"
fi

if [[ ! -f "$ENV_FILE" ]]; then
  echo "Bilgi: '$ENV_FILE' bulunamadı, oluşturuluyor..."
  touch "$ENV_FILE"
  chmod 600 "$ENV_FILE"
fi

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

prompt_and_set() {
  local var_name="$1"
  local is_required="$2"

  while true; do
    read -r -p "'$var_name' değerini tanımlamak/güncellemek ister misiniz? (e/h): " answer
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
        echo "Tamam: '$var_name' güncellendi."
        return 0
        ;;
      h|hayir|hayır|n|no)
        echo "Atlandı: '$var_name' değiştirilmedi."
        if [[ "$is_required" -eq 1 && -z "${EXISTING_VALS[$var_name]:-}" ]]; then
          return 1
        fi
        return 0
        ;;
      *)
        echo "Lütfen 'e' veya 'h' girin."
        ;;
    esac
  done
}

missing_count=0

for var_name in "${REQUIRED_VARS[@]}"; do
  current_val="${EXISTING_VALS[$var_name]:-}"
  if [[ -z "$current_val" ]]; then
    echo ""
    echo "Eksik zorunlu değişken: $var_name"
    if ! prompt_and_set "$var_name" 1; then
      missing_count=$((missing_count + 1))
    fi
  elif [[ "$UPDATE_EXISTING" -eq 1 ]]; then
    echo ""
    echo "Mevcut değişken: $var_name"
    prompt_and_set "$var_name" 1 || true
  else
    echo "OK: $var_name tanımlı."
  fi
done

for opt_name in "${OPTIONAL_VARS[@]}"; do
  current_val="${EXISTING_VALS[$opt_name]:-}"
  if [[ -z "$current_val" ]]; then
    echo ""
    echo "Eksik isteğe bağlı değişken: $opt_name"
    prompt_and_set "$opt_name" 0 || true
  elif [[ "$UPDATE_EXISTING" -eq 1 ]]; then
    echo ""
    echo "Mevcut isteğe bağlı değişken: $opt_name"
    prompt_and_set "$opt_name" 0 || true
  fi
done

echo ""
if [[ "$missing_count" -gt 0 ]]; then
  echo "Dikkat: $missing_count adet zorunlu değişken eksik."
  exit 1
fi

echo "Tüm zorunlu .env değişkenleri güncel."
exit 0