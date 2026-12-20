#!/usr/bin/env bash
set -euo pipefail

# Betik nereden çalıştırılırsa çalıştırılsın proje kök dizinine geç
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
cd "$PROJECT_ROOT"

ENV_FILE=".env"
UPDATE_EXISTING=0
GENERATE_MISSING=0
PROFILE=""
GENERATED_VARS=()

usage() {
  cat <<'EOF'
Kullanım: ./scripts/init.sh [SEÇENEKLER]

.env dosyasındaki değişkenleri denetler, eksikleri tamamlar ve
şifre/secret gibi değerleri güvenli şekilde üretmeyi teklif eder.

Seçenekler:
      --dev             Geliştirme profili (docker-compose-dev.yaml).
      --prod            Üretim profili (docker-compose-prod.yaml).
                        Profil seçildiğinde .env içindeki COMPOSE_FILE da
                        buna göre ayarlanır; böylece 'docker compose ...'
                        ve scripts/update.sh doğru dosyayı kullanır.
  -g, --generate        Eksik veya örnek/placeholder durumundaki şifre,
                        secret ve token değerlerini sormadan otomatik üretir.
  -u, --update          Mevcut değerleri de tek tek sorar/günceller.
                        (Şifre/secret'lar için "otomatik üret" seçeneği sunulur.)
      --env-file=DOSYA  Varsayılan '.env' yerine başka bir env dosyası kullanır.
  -h, --help            Bu yardım metnini gösterir.

Örnekler:
  ./scripts/init.sh --dev           # Dev .env hazırla, COMPOSE_FILE=dev
  ./scripts/init.sh --prod          # Prod .env hazırla, COMPOSE_FILE=prod
  ./scripts/init.sh --prod --generate  # Eksik/örnek secret'ları sormadan üret
  ./scripts/init.sh --update        # Tüm değişkenleri gözden geçir

Not: Üretilen değerler yalnızca harf ve rakamlardan oluşur. Böylece
postgres:// URI'leri ve JSON/JWT kullanımları bozulmaz. Daha önce
başlatılmış bir veritabanında DB_PASSWORD değerini değiştirmek
bağlantıyı bozabilir; gerekirse Docker volume'ünü sıfırlayın.
EOF
}

for arg in "$@"; do
  case "$arg" in
    --prod)
      PROFILE="prod"
      ;;
    --dev)
      PROFILE="dev"
      ;;
    --update|-u)
      UPDATE_EXISTING=1
      ;;
    --generate|-g)
      GENERATE_MISSING=1
      ;;
    --env-file=*)
      ENV_FILE="${arg#*=}"
      ;;
    --help|-h)
      usage
      exit 0
      ;;
    *)
      echo "Uyarı: Bilinmeyen argüman: $arg" >&2
      ;;
  esac
done

COMPOSE_TARGET=""
case "$PROFILE" in
  prod)
    COMPOSE_TARGET="docker-compose-prod.yaml"
    ;;
  dev)
    COMPOSE_TARGET="docker-compose-dev.yaml"
    ;;
esac

# Profil seçildiyse ona uygun zorunlu değişkenleri ayarla.
# Prod stack'inde pgAdmin yoktur; dev'de vardır.
if [[ "$PROFILE" == "prod" ]]; then
  REQUIRED_VARS=(
    "DB_USER"
    "DB_PASSWORD"
    "DB_NAME"
    "JWT_SECRET"
    "CLOUDFLARE_TUNNEL_TOKEN"
  )
elif [[ "$PROFILE" == "dev" ]]; then
  REQUIRED_VARS=(
    "DB_USER"
    "DB_PASSWORD"
    "DB_NAME"
    "JWT_SECRET"
    "PGADMIN_EMAIL"
    "PGADMIN_PASSWORD"
    "CLOUDFLARE_TUNNEL_TOKEN"
  )
fi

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

# Örnek env dosyası: profil seçildiyse ona uygun olan tercih edilir;
# aksi halde repoda 'env.example' (ve eski kurulumlarla uyum için '.env.example')
# kullanılır.
EXAMPLE_FILE=""
if [[ "$PROFILE" == "prod" ]]; then
  for candidate in "env.prod.example" ".env.prod.example" ".env.example" "env.example"; do
    if [[ -f "$candidate" ]]; then
      EXAMPLE_FILE="$candidate"
      break
    fi
  done
else
  for candidate in ".env.example" "env.example"; do
    if [[ -f "$candidate" ]]; then
      EXAMPLE_FILE="$candidate"
      break
    fi
  done
fi

# Örnek dosyadaki değerler: bir değer hâlâ örnek değerdeyse
# kullanıcı onu değiştirmemiş kabul edilir.
declare -A EXAMPLE_VALS=()

# Örnek dosya varsa oradaki yeni anahtarları da otomatik listeye ekle
if [[ -n "$EXAMPLE_FILE" ]]; then
  while IFS= read -r raw_line || [[ -n "$raw_line" ]]; do
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    line="${line%"${line##*[![:space:]]}"}"
    [[ -z "$line" || "${line:0:1}" == "#" || "$line" != *"="* ]] && continue
    [[ "$line" == export\ * ]] && line="${line#export }"
    key="${line%%=*}"
    key="${key#"${key%%[![:space:]]*}"}"
    key="${key%"${key##*[![:space:]]}"}"
    [[ -z "$key" ]] && continue

    example_val="${line#*=}"
    example_val="${example_val#"${example_val%%[![:space:]]*}"}"
    example_val="${example_val%"${example_val##*[![:space:]]}"}"
    if [[ "$example_val" =~ ^\"(.*)\"$ ]]; then
      example_val="${BASH_REMATCH[1]}"
    elif [[ "$example_val" =~ ^\'(.*)\'$ ]]; then
      example_val="${BASH_REMATCH[1]}"
    fi
    EXAMPLE_VALS["$key"]="$example_val"

    already_in_list=0
    for item in "${REQUIRED_VARS[@]}" "${OPTIONAL_VARS[@]}"; do
      if [[ "$item" == "$key" ]]; then
        already_in_list=1
        break
      fi
    done
    # COMPOSE_FILE profil tarafından yönetilir; otomatik listeye ekleme.
    if [[ "$already_in_list" -eq 0 && "$key" != "COMPOSE_FILE" ]]; then
      REQUIRED_VARS+=("$key")
    fi
  done < "$EXAMPLE_FILE"
fi

is_secret_var() {
  case "$1" in
    *PASSWORD*|*SECRET*|*TOKEN*|*API_KEY*|*PRIVATE_KEY*) return 0 ;;
    *) return 1 ;;
  esac
}

# Dış servisten alınması gereken, rastgele üretilemeyecek değerler
is_external_secret_var() {
  case "$1" in
    CLOUDFLARE_TUNNEL_TOKEN|GITHUB_TOKEN|AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN|SMTP_PASSWORD|SMTP_KEY|SMTP_PASS)
      return 0
      ;;
    *) return 1 ;;
  esac
}

is_generatable_var() {
  is_secret_var "$1" || return 1
  is_external_secret_var "$1" && return 1
  return 0
}

# Boş, .env.example ile aynı veya bilinen placeholder metinlerinden biri mi?
is_placeholder_value() {
  local var_name="$1"
  local val="$2"
  local example_val="${EXAMPLE_VALS[$var_name]:-}"

  [[ -z "$val" ]] && return 0
  [[ -n "$example_val" && "$val" == "$example_val" ]] && return 0

  local lower="${val,,}"
  case "$lower" in
    replace-*|*replace-with*|changeme|change-me|change_me|your-*|*your-*-here*|placeholder*|*placeholder*|todo|todo-*|0|null|none|test|demo)
      return 0
      ;;
  esac

  # Kısa şifre/secret/token değerleri de placeholder kabul edilir.
  if is_secret_var "$var_name" && [[ "${#val}" -lt 8 ]]; then
    return 0
  fi

  return 1
}

# Sadece harf ve rakamlardan oluşan rastgele değer üretir.
gen_alnum() {
  local length="$1"
  local out=""

  if command -v openssl >/dev/null 2>&1; then
    out="$(openssl rand -base64 $((length * 2)) 2>/dev/null | tr -dc 'A-Za-z0-9' | cut -c "1-${length}" || true)"
  fi

  if [[ "${#out}" -lt "$length" ]]; then
    out="$( ( set +o pipefail; LC_ALL=C tr -dc 'A-Za-z0-9' </dev/urandom 2>/dev/null | head -c "$length" ) || true )"
  fi

  if [[ "${#out}" -lt "$length" ]]; then
    echo "Hata: Güvenli rastgele değer üretilemedi (openssl veya /dev/urandom gerekli)." >&2
    return 1
  fi

  printf '%s' "${out:0:length}"
}

generate_value_for_var() {
  local var_name="$1"
  local length

  case "$var_name" in
    *JWT_SECRET*|*SECRET*)
      length=64
      ;;
    *TOKEN*)
      length=48
      ;;
    *PASSWORD*)
      length=24
      ;;
    *)
      length=32
      ;;
  esac

  gen_alnum "$length"
}

if [[ ! -f "$ENV_FILE" ]]; then
  if [[ -n "$EXAMPLE_FILE" ]]; then
    echo "Bilgi: '$ENV_FILE' bulunamadı, '$EXAMPLE_FILE' dosyasından oluşturuluyor..."
    cp "$EXAMPLE_FILE" "$ENV_FILE"
  else
    echo "Bilgi: '$ENV_FILE' bulunamadı, oluşturuluyor..."
    touch "$ENV_FILE"
  fi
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
    val="${val#"${val%%[![:space:]]*}"}"
    val="${val%"${val##*[![:space:]]}"}"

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
  local reason="${3:-missing}"
  local answer=""
  local new_val=""
  local generated=""
  local current_val="${EXISTING_VALS[$var_name]:-}"

  echo ""
  local context="Eksik zorunlu değişken"
  [[ "$is_required" -eq 0 ]] && context="Eksik isteğe bağlı değişken"
  case "$reason" in
    placeholder)
      echo "'$var_name' hâlâ örnek/placeholder değerde."
      ;;
    update)
      echo "Mevcut değişken: $var_name"
      ;;
    *)
      echo "$context: $var_name"
      ;;
  esac

  if is_generatable_var "$var_name"; then
    [[ -n "$current_val" ]] && echo "Mevcut değer korunabilir."
    echo "  [g] Otomatik güçlü değer üret"
    echo "  [e] Elle değer gir"
    echo "  [h] Atla"

    while true; do
      if ! read -r -p "Seçim (g/e/h): " answer; then
        echo ""
        echo "Girdi alınamadı; '$var_name' atlanıyor."
        if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
          return 1
        fi
        return 0
      fi

      case "${answer,,}" in
        g|generate|uret|üret)
          if ! generated="$(generate_value_for_var "$var_name")"; then
            return 1
          fi
          upsert_env_var "$var_name" "$generated"
          GENERATED_VARS+=("$var_name")
          echo "Tamam: '$var_name' için güçlü bir değer üretildi ve '$ENV_FILE' dosyasına yazıldı."
          return 0
          ;;
        e|elle|m|manuel|y|yes)
          if ! read -r -s -p "$var_name değerini girin: " new_val; then
            echo ""
            echo "Girdi alınamadı; '$var_name' değiştirilmedi."
            if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
              return 1
            fi
            return 0
          fi
          echo ""
          if [[ -z "$new_val" ]]; then
            echo "Uyarı: Boş değer kaydedilemez. Tekrar deneyin."
            continue
          fi
          upsert_env_var "$var_name" "$new_val"
          echo "Tamam: '$var_name' güncellendi."
          return 0
          ;;
        h|hayir|hayır|atla|n|no)
          if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
            echo "Atlandı: '$var_name' boş bırakıldı."
            return 1
          fi
          echo "Atlandı: '$var_name' değiştirilmedi."
          return 0
          ;;
        *)
          echo "Lütfen 'g', 'e' veya 'h' girin."
          ;;
      esac
    done
  fi

  # Otomatik üretilemeyen değişkenler (ör. Cloudflare tunnel token)
  while true; do
    if ! read -r -p "'$var_name' değerini tanımlamak/güncellemek ister misiniz? (e/h): " answer; then
      echo ""
      echo "Girdi alınamadı; '$var_name' atlanıyor."
      if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
        return 1
      fi
      return 0
    fi

    case "${answer,,}" in
      e|evet|y|yes)
        if is_secret_var "$var_name"; then
          if ! read -r -s -p "$var_name değerini girin: " new_val; then
            echo ""
            echo "Girdi alınamadı; '$var_name' değiştirilmedi."
            if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
              return 1
            fi
            return 0
          fi
          echo ""
        else
          if ! read -r -p "$var_name değerini girin: " new_val; then
            echo ""
            echo "Girdi alınamadı; '$var_name' değiştirilmedi."
            if [[ "$is_required" -eq 1 && -z "$current_val" ]]; then
              return 1
            fi
            return 0
          fi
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

# Profil seçildiyse COMPOSE_FILE'ı .env'ye yaz (docker compose ve update.sh bunu okur).
if [[ -n "$COMPOSE_TARGET" ]]; then
  current_compose="${EXISTING_VALS[COMPOSE_FILE]:-}"
  if [[ "$current_compose" != "$COMPOSE_TARGET" ]]; then
    upsert_env_var "COMPOSE_FILE" "$COMPOSE_TARGET"
    echo "OK: COMPOSE_FILE='$COMPOSE_TARGET' olarak ayarlandı ($PROFILE profili)."
  else
    echo "OK: COMPOSE_FILE zaten '$COMPOSE_TARGET'."
  fi
fi

missing_count=0

for var_name in "${REQUIRED_VARS[@]}"; do
  current_val="${EXISTING_VALS[$var_name]:-}"
  reason=""

  if [[ -z "$current_val" ]]; then
    reason="missing"
  elif is_secret_var "$var_name" && is_placeholder_value "$var_name" "$current_val"; then
    reason="placeholder"
  fi

  if [[ -n "$reason" ]]; then
    # --generate: eksik/örnek secret'ları sormadan üret
    if [[ "$GENERATE_MISSING" -eq 1 ]] && is_generatable_var "$var_name"; then
      echo ""
      echo "Üretiliyor: '$var_name' (güçlü rastgele değer)..."
      generated="$(generate_value_for_var "$var_name")"
      upsert_env_var "$var_name" "$generated"
      GENERATED_VARS+=("$var_name")
      echo "Tamam: '$var_name' üretildi ve '$ENV_FILE' dosyasına yazıldı."
      continue
    fi

    if ! prompt_and_set "$var_name" 1 "$reason"; then
      missing_count=$((missing_count + 1))
    fi
  elif [[ "$UPDATE_EXISTING" -eq 1 ]]; then
    prompt_and_set "$var_name" 1 "update" || true
  else
    echo "OK: $var_name tanımlı."
  fi
done

for opt_name in "${OPTIONAL_VARS[@]}"; do
  current_val="${EXISTING_VALS[$opt_name]:-}"
  if [[ -z "$current_val" ]]; then
    prompt_and_set "$opt_name" 0 "missing" || true
  elif [[ "$UPDATE_EXISTING" -eq 1 ]]; then
    prompt_and_set "$opt_name" 0 "update" || true
  fi
done

echo ""
if [[ "$missing_count" -gt 0 ]]; then
  echo "Dikkat: $missing_count adet zorunlu değişken eksik."
  exit 1
fi

if [[ "${#GENERATED_VARS[@]}" -gt 0 ]]; then
  echo "Otomatik üretilen değerler: ${GENERATED_VARS[*]}"
  echo "Değerler '$ENV_FILE' dosyasına yazıldı (izin: 600)."
fi

# Kullanıcı atladıysa kalan placeholder'ları hatırlat
REMAINING_PLACEHOLDERS=()
for var_name in "${REQUIRED_VARS[@]}"; do
  current_val="${EXISTING_VALS[$var_name]:-}"
  if is_secret_var "$var_name" && is_placeholder_value "$var_name" "$current_val"; then
    REMAINING_PLACEHOLDERS+=("$var_name")
  fi
done

if [[ "${#REMAINING_PLACEHOLDERS[@]}" -gt 0 ]]; then
  echo ""
  echo "Dikkat: Şu değişkenler hâlâ örnek/placeholder değerde: ${REMAINING_PLACEHOLDERS[*]}"
  echo "Üretmek için './scripts/init.sh --generate' çalıştırın veya '$ENV_FILE' dosyasını elle güncelleyin."
  echo "Tüm zorunlu değişkenler tanımlı; yukarıdaki örnek değerleri güncellemeyi unutmayın."
  exit 0
fi

echo "Tüm zorunlu .env değişkenleri güncel."
exit 0
