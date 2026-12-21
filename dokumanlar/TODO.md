# 🚀 Project Roadmap & TODO

Bu dosya projenin geliştirme adımlarını ve ajana verilecek görevleri içerir.

**Öncelik sırası:** `P0` (kritik güvenlik) → `P1` (veri bütünlüğü / hatalar) → `KVKK` (veri yaşam döngüsü) → `P2` (altyapı, CI, operasyon, dokümantasyon).
**P0 maddeleri tamamlanmadan `DB-01` veya yeni özellik geliştirmesine başlanması önerilmez.**

**Doğrulama notasyonu:** Aşağıdaki kabul kriterlerinde `${API}` = `https://www.selmaogulturk.com/api` (dev için `http://127.0.0.1:8080/api`), `${TOKEN}` = geçerli bir kullanıcı JWT'si, `${PSY_TOKEN}` = `psychologist` rolündeki kullanıcı JWT'si, `${ADMIN_TOKEN}` = `admin` rolündeki kullanıcı JWT'si. SQL sorguları `psql` ile `mmpi_db` veritabanında çalıştırılır.

---

## ⏳ Sıradaki Görev (In Progress)
<!-- Şu an aktif işlenen tek görevi buraya taşı -->

- [ ] **[DB-01] Cinsiyet (Gender) Kolonunun Refaktör Edilmesi**
  - **Mevcut Durum:** Veritabanında `Cinsiyet` kolonu string olarak `"erkek"` / `"kadin"` değerlerini tutuyor.
  - **Hedef:** Bu yapıyı enum formatına (`MALE`, `FEMALE`, `OTHER`, `PREFER_NOT_TO_SAY`) çevirmek ve veritabanı standartlarına uygun hale getirmek (İngilizce isimlendirme: `gender`). Karışıklığı engellemek için, cinsiyetin tanımı için ayrı bir tablo oluşturulmalı ve bu tablo üzerinden değerler tutulmalı. Bu tabloda id, kod, tanım, durum, oluşturma tarihi, güncellenme tarihi ve açıklama alanları olmalı. Uygulama dili türkçe. Bu yüzden sadece türkçe açıklama yeterli olacaktır. Bu değişikliği yaparken, bu tablonun oluşturulmasını sağlayan migration dosyalarını da oluşturmalısın.
  - **Kapsam / Etkilenecek Dosyalar:**
    - Veritabanı şeması ve migration dosyaları
    - Backend User modeli ve DTO/Request tipleri
    - Frontend profil ve kayıt formları
  - **Kabul Kriterleri (Acceptance Criteria):**
    - [ ] DB migration sorunsuz çalışmalı, mevcut veriler yeni enum'a map edilmeli.
    - [ ] API endpoint'leri yeni `gender` enum değerlerini kabul etmeli.
    - [ ] Type tanımları (Typescript/Python/C# vb.) güncellenmeli.
  - **Not:** Bu projede TypeScript/Python/C# backend veya DTO katmanı yok (PostgreSQL + PostgREST + vanilla JS). Bu satırlar `DOC-01` kapsamında gerçek mimariye göre (PostgREST tablosu + frontend `genderMap`) düzeltilecek.

---

## 🔴 P0 — Acil Güvenlik

> Saldırganın kimlik doğrulaması olmadan (`anon`) veya herhangi bir `psychologist` hesabıyla üretimdeki kişisel/özel nitelikli sağlık verisine erişebildiği maddeler. Bu bölümdeki işler tamamlanmadan yeni özellik yayınlanmamalıdır.

### 🔐 Gizli Bilgiler ve Hesaplar

- [ ] **[SEC-01] Sızan secret'ların rotasyonu ve git geçmişinden temizlenmesi**
  - **Mevcut Durum:** `env.example` içinde gerçek formatlı `JWT_SECRET`, `DB_PASSWORD`, `PGADMIN_EMAIL`, `PGADMIN_PASSWORD` değerleri duruyor. `git log -S` ile doğrulandı: bu değerler git geçmişine de işlenmiş (`5fb4ef3`, `deed859` ve sonrası). Repoyu gören herkes, üretim aynı değerleri kullandıysa admin JWT'si imzalayabilir.
  - **Yapılması Gereken:**
    1. `JWT_SECRET`, `DB_PASSWORD`, SMTP parolası, Cloudflare Tunnel token'ı ve pgAdmin parolası için yeni, yüksek entropili değerler üret (`openssl rand -base64 48` vb.) ve üretim `.env`'ine işle. Postgres şifresi değişince mevcut `pg_data` volume'u eski şifreyi korur; `ALTER USER` veya volume yeniden init prosedürü dokümante edilip uygulanmalı.
    2. `env.example` içindeki tüm değerleri `CHANGE_ME` / boş placeholder ile değiştir.
    3. Git geçmişini `git filter-repo` (veya BFG) ile temizle, tüm ekip üyeleriyle force-push koordinasyonu yap.
    4. `database/02_postgrest_setup.sql` içindeki kullanılmayan `api.set_jwt_secret()` fonksiyonunu (hardcoded `'super-secret-jwt-key-change-this-in-production'`) kaldır; `00_postgrest_setup.sql` kopyası da `INFRA-02`'de silinecek.
    5. Sızıntıyı tekrar önlemek için `gitleaks` kontrolünü CI'a ekle (`INFRA-01`).
  - **Kapsam:** `env.example`, `.env` (ignore'lu), git geçmişi, `database/02_postgrest_setup.sql`, `scripts/init.sh`, `.github/workflows/`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `env.example` içinde hiçbir gerçek/çalışan secret değeri yok (yalnızca placeholder veya boş).
    - [ ] `git log --all -S '<eski JWT_SECRET parçası>'`, `git log --all -S 'GuvenliAdminParola'` boş dönüyor.
    - [ ] Üretim, yeni secret'larla `docker compose up -d --build` sonrası ayakta; eski JWT'ler 401 alıyor.
    - [ ] `grep -rn "super-secret-jwt-key" database/ docker-compose*.yaml postgrest.conf` → 0 sonuç.
    - [ ] `gitleaks detect` (veya CI karşılığı) temiz.

- [ ] **[SEC-02] Varsayılan admin hesabı ve test betiğindeki kimlik bilgileri**
  - **Mevcut Durum:** `database/01_schema.sql:375` `admin@psikolog.com` / `admin123` hesabını bcrypt cost 6 ile seed ediyor; `05_setup_admin.sql` bu hesabı aktifleştiriyor. `frontend/tests/status.sh` bu kullanıcı adı/parolayı üretim URL'ine karşı açıkça kullanıyor. `frontend/tests/` altında üretim adresleri hardcoded.
  - **Yapılması Gereken:**
    1. Üretimde mevcut admin parolasını değiştir; `admin@psikolog.com` hesabının varlığını/rolünü denetle.
    2. Seed'i kapat: migration yalnızca `is_active=false` + rastgele parola hash'i ile (veya hiç) kullanıcı oluştursun; ilk yönetici `scripts/init.sh` / setup sihirbazı üzerinden güvenli şekilde oluşturulsun.
    3. `gen_salt('bf', 12)` (veya daha yüksek) kullan; `api.login()` içindeki karşılaştırmayı sabit zamanlı hale getirmek yerine `crypt(password, hash) = hash` sonucunu tek boolean olarak değerlendir (mevcut `!=` erken çıkış yapıyor; davranışı koru, `pgcrypto` içi sabit zamanlı).
    4. `status.sh` içindeki kimlik bilgilerini ve üretim URL varsayılanını kaldır; betiği `scripts/smoke-test.sh` olarak taşı, kullanıcı/parola/URL yalnızca ortam değişkeninden gelsin (`SMOKE_ADMIN_EMAIL`, `SMOKE_ADMIN_PASSWORD`, `SMOKE_URL`) ve env yoksa `SKIP` et (`DOC-02` + `TEST-01`).
  - **Kapsam:** `database/01_schema.sql`, `database/05_setup_admin.sql`, `database/02_postgrest_setup.sql` (`api.login`), `frontend/tests/status.sh`, `scripts/`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Yeni kurulumda `admin@psikolog.com` / `admin123` ile giriş başarısız (`POST $API/rpc/login` → 4xx).
    - [ ] Üretimde bilinen/zayıf hiçbir admin parolası yok; giriş yapan tüm kullanıcıların `password_hash` maliyeti ≥ 12.
    - [ ] `grep -rn "admin123\|psikolog1@psikolog.com" --exclude-dir=.git --exclude=*.md .` → yalnızca `dokumanlar/` içindeki tarihsel notlar (veya 0 sonuç).
    - [ ] `status.sh` hiçbir üretim kimlik bilgisi/URL'i içermiyor veya repodan kaldırıldı.

### 🛡️ Yetkilendirme ve Erişim Denetimi

- [ ] **[AUTH-01] Satır düzeyi güvenlik (RLS) ve `anon` erişim sınırı**
  - **Mevcut Durum:** `database/` altında hiç `ENABLE ROW LEVEL SECURITY` / `CREATE POLICY` yok. `02_postgrest_setup.sql:274-279` `anon` rolüne `participants` ve `test_results` üzerinde `SELECT, INSERT, UPDATE`, `reports` üzerinde `SELECT`, `test_results_min` görünümünde `SELECT` veriyor. Sonuç: internetten, giriş yapmadan `GET /api/participants?select=*`, `GET /api/test_results?select=*`, `GET /api/reports?select=*` ile tüm TCKN / e-posta / 566 cevaplık sağlık verisi dökülebilir; `PATCH /api/test_results?id=eq.<id>` ile herhangi bir katılımcının sonucu değiştirilebilir. Katılımcı oturumu diye bir kavram DB'de yok.
  - **Yapılması Gereken:**
    1. Katılımcı akışı için imzalı, kısa ömürlü bir "katılımcı oturumu" (participant token) tanımla (sunucu tarafında `api.start_session(p_tc_no, ...)` benzeri `SECURITY DEFINER` RPC; dönüş: aktif `test_result` id'si + token; ham katılımcı satırı dönmez).
    2. Katılımcı akışının tüm okuma/yazmalarını dar RPC'lere taşı: `api.save_answers`, `api.submit_test`, `api.get_my_report`, `api.resume_session`. Bunlar token + `session_code` sahipliğini doğrulasın.
    3. `participants`, `test_results`, `test_results_min`, `reports`, tüm `email`/`audit`/`consent` tablolarında RLS'i aç ve politika yaz (veya bu tabloların `anon`/`authenticated` erişimini tamamen kaldır, yalnızca RPC bırak).
    4. `anon` için kalan doğrudan erişim yalnızca herkese açık içerik olsun: `questions`, `kvkk`, `page_content`, `psychologists` ve `10_personal_info_references.sql` referans tabloları (`SELECT`), referans tablolara `INSERT/UPDATE` olmasın.
    5. Frontend'deki `PG_API.from('participants'|'test_results'|'reports')` çağrılarını grep'leyip RPC/token akışına çevir (`personal-info.js`, `mmpi-test.js`, `mmpi-storage.js`, `test-complete.html`, `test-devam.html`, `report.js`, `reports.js`, `test-results.js`, `participants.js`, `analytics.js`).
  - **Kapsam:** `database/01_schema.sql`, `02_postgrest_setup.sql`, yeni migration (`18_rls_participant_access.sql`), `frontend/assets/js/*` ilgili tüm çağrılar, `dokumanlar/PROJECT_INFORMATION.md`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `SELECT relname, relrowsecurity FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r','v') AND relname IN ('participants','test_results','reports');` satırlarının tamamında RLS açık (veya `anon` yetkisi tamamen yok).
    - [ ] `SELECT has_table_privilege('anon','public.participants','SELECT'), has_table_privilege('anon','public.test_results','SELECT'), has_table_privilege('anon','public.reports','SELECT');` → hepsi `f`.
    - [ ] `curl -s "$API/participants?select=*"` → boş dizi veya 401/403; hiçbir koşulda katılımcı satırı dönmez.
    - [ ] `curl -s -X PATCH "$API/test_results?id=eq.<herhangi>" -H "Content-Type: application/json" -d '{"status":"completed"}'` → 401/403 veya 0 satır etkilenir; DB'de değişiklik yok.
    - [ ] Katılımcı akışı uçtan uca çalışıyor: `personal-info → kvkk → test → kaydet/devam et → tamamla → rapor` (bkz. `TEST-01`), yalnızca RPC'lerle ve kendi verisini görerek.
    - [ ] Bir katılımcı token'ı ile başka bir `test_result` id'sine erişim → 403.

- [ ] **[AUTH-02] `ALTER DEFAULT PRIVILEGES` ile `anon`'a otomatik yetki verilmesinin kaldırılması**
  - **Mevcut Durum:** `02_postgrest_setup.sql:298` `ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE ON TABLES TO anon;`. Bu satır, sonradan eklenecek her tabloyu (token, not, dosya, denetim kaydı) dünyaya açık ve yazılabilir yapar. `16` ve `17` migration'larındaki `REVOKE`lar bu yüzden elle eklenmiş.
  - **Yapılması Gereken:** Satırı ve `00_postgrest_setup.sql` kopyasındakini kaldır; `anon` yetkilerini her migration'da yalnızca ilgili tablo için açıkça `GRANT`'la ver. Yeni migration'da mevcut tablolar için `REVOKE ALL FROM anon` çalıştırıp `AUTH-01`'deki kamuya açık select'leri tekrar ver.
  - **Kapsam:** `database/02_postgrest_setup.sql`, yeni migration, `database/database_tables.md` (Roles & Schemas bölümü).
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `\ddp` çıktısında `anon` için default privilege tanımı yok.
    - [ ] Test: `CREATE TABLE public.__priv_probe(id int); SELECT has_table_privilege('anon','public.__priv_probe','SELECT');` → `f`; ardından `DROP TABLE public.__priv_probe;`.
    - [ ] `AUTH-01` sonrası `anon` yalnızca açıkça listelenen tablolarda `SELECT` yapabilir (yeni eklenen hiçbir tabloda otomatik yetki yok).

- [ ] **[AUTH-03] Yetkilendirmenin veritabanı rolüne taşınması (`admin` / `psychologist` ayrımı)**
  - **Mevcut Durum:** Tüm kullanıcılar PostgREST'te aynı `authenticated` rolüne düşüyor. `02_postgrest_setup.sql:316-319` `authenticated`'a `public` şemasındaki **tüm tablolarda ALL** yetkisi veriyor. Admin/psikolog ayrımı yalnızca frontend'de (`AuthService.isAdmin()`, `page_permissions.js`) ve `localStorage`'da tutulan rol bilgisinde. Sonuç: `psychologist` JWT'si doğrudan PostgREST'e giderek:
    - `PATCH /api/users?id=eq.<kendi-id>` `{"role":"admin"}` → admin olabilir,
    - `GET /api/users?select=email,password_hash` → tüm parola hash'lerini (offline kırma için) okuyabilir,
    - `DELETE /api/test_results?id=eq.<id>` → raporlarla birlikte silebilir,
    - `rpc/create_user` / `rpc/update_user` (`authenticated`'a açık, içeride rol kontrolü yok) ile başka kullanıcının parolasını/rolünü değiştirebilir.
    `users` tablosundaki `role_name` yalnızca JWT içinde bir ipucu; PostgREST rol ataması `role` claim'i üzerinden `authenticated` sabit.
  - **Yapılması Gereken:** Rol kontrolü DB'de uygulanacak şekilde `role` claim'ini DB rolüne eşle (`admin`, `psychologist` DB rolleri; PostgREST `db-uri` kullanıcısı bu rollere üye olacak şekilde `authenticator` veya yetkili kullanıcı). Alternatif olarak `authenticated` rolünün tablo yetkileri alınır ve tüm admin/psikolog işlemleri içeride rol kontrolü yapan `SECURITY DEFINER` RPC'lerden geçirilir. Her iki durumda hedef davranış aynıdır:
    1. `admin` rolü tüm yönetim tablolarına/yetkilerine sahip; `psychologist` yalnızca `page_permissions` tablosunda `psychologist=true` olan sayfaların gerektirdiği tablolara ve kendi verisine sınırlı.
    2. `users` tablosuna doğrudan erişim yok; kullanıcı listeleme/oluşturma/güncelleme yalnızca admin rolüyle çağrılabilen RPC'lerden geçer. `password_hash` hiçbir API yanıtında yer almaz.
    3. `page_permissions` kontrolü sunucu tarafında da geçerli (frontend kontrolü yalnızca kullanıcı deneyimi için kalır).
    4. `role_name` claim'i yalnızca UI içindir; yetki kararı DB rolünden gelir.
  - **Kapsam:** `database/02_postgrest_setup.sql`, yeni migration, `docker-compose*.yaml`, `postgrest.conf`, `frontend/assets/js/page-permissions.js` ve tüm admin sayfaları, `frontend/admin/settings-admins.html`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `${PSY_TOKEN}` ile `PATCH $API/users?id=eq.<kendi-id>` `{"role":"admin"}` → 401/403 veya 42501; kullanıcı rolü DB'de değişmemiş.
    - [ ] `${PSY_TOKEN}` ile `GET $API/users?select=password_hash` → 403 veya boş/ yetkisiz; hiçbir hash dönmüyor.
    - [ ] `${PSY_TOKEN}` ile `POST $API/rpc/update_user` başka kullanıcının parolasını değiştiremiyor/rolünü admin yapamıyor → 403/42501.
    - [ ] `${PSY_TOKEN}` ile `DELETE $API/test_results?id=eq.<herhangi>` → 403 veya 0 satır.
    - [ ] `${ADMIN_TOKEN}` ile aynı işlemler (uygun RPC'ler üzerinden) başarılı; admin panel kullanıcı yönetimi çalışıyor.
    - [ ] `GET $API/page_permissions` sonucunda `psychologist=false` olan sayfaya psikolog rolüyle veri çekme denemesi 403 döner; psikolog kendi izinli sayfalarını kullanabilir.

- [ ] **[AUTH-04] `SECURITY DEFINER` fonksiyonlarının sıkılaştırılması**
  - **Mevcut Durum:** `02_postgrest_setup.sql` içinde `api.login`, `public.login`, `public.create_user`, `public.update_user`, `public.me` `SECURITY DEFINER` olarak tanımlı; hiçbirinde `SET search_path` yok. `create_user`/`update_user` `authenticated` rolüne açık ve içeride admin rolü kontrolü yapmıyor. `api.set_jwt_secret` hardcoded secret içeriyor.
  - **Yapılması Gereken:**
    1. Tüm `SECURITY DEFINER` fonksiyonlara `SET search_path = public, pg_temp` ekle (ve gövdede şema nitelemesi kullan).
    2. `create_user`, `update_user` ve varsa diğer yönetici RPC'lerinde JWT claim'inden rol doğrula (`current_setting('request.jwt.claims', true)::jsonb->>'role_name' = 'admin'` veya DB rolü `current_user` kontrolü); değilse `RAISE EXCEPTION 'Admin permission required' USING ERRCODE = '42501'`.
    3. Bu fonksiyonların `EXECUTE` yetkisini yalnızca admin rolüne ver; `PUBLIC`/`authenticated`/`anon`'dan `REVOKE` et.
    4. `api.set_jwt_secret`'i sil (`SEC-01`).
    5. `api.login` içindeki JWT ömrünü makul seviyeye çek (24 saat → ör. 2 saat) ve `token_version` ekle (`AUTH-08`).
  - **Kapsam:** `database/02_postgrest_setup.sql`, `database/00_postgrest_setup.sql` (silinecek), yeni migration.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `SELECT proname FROM pg_proc WHERE prosecdef AND (proconfig IS NULL OR NOT EXISTS (SELECT 1 FROM unnest(proconfig) c WHERE c LIKE 'search_path=%'));` → 0 satır.
    - [ ] `create_user`/`update_user` `psikolog` token'ı ile çağrıldığında `42501`/403; yanıt gövdesi yetki hatası içeriyor ve kullanıcı oluşmuyor/değişmiyor.
    - [ ] `SELECT has_function_privilege('authenticated','public.update_user(uuid,text,text,text,text,boolean)','EXECUTE');` → `f` (rol ayrımı sonrası `admin` için `t`).
    - [ ] `api.login` token `exp` süresi ≤ 2 saat.

- [ ] **[AUTH-05] Rapor görüntüleme ve `/uploads` erişiminin kilitlenmesi**
  - **Mevcut Durum:** `report.html` kimlik doğrulama olmadan açılıyor ve `report.js:60` raporu yalnızca URL'deki `?id=` ile `PG_API.from('reports')` üzerinden çekiyor. `anon` `reports` ve `test_results` okuyabildiği için rapor UUID'si bilinen/görülen her rapor herkese açık (ve `AUTH-01` ile birlikte tüm raporlar dökülebilir). `nginx/*.conf` `/uploads/` dizinini kimlik doğrulamasız statik olarak sunuyor; yüklenen PDF/görseller URL'yi bilen herkese açık.
  - **Yapılması Gereken:**
    1. `report.html` erişimini oturum + sahiplik kontrolüne bağla: admin/psikolog oturumu veya geçerli katılımcı oturumu (`AUTH-01`) şart; rapor içeriği `api.get_report(p_report_id)` benzeri yetki kontrollü RPC'den gelsin. Yetkisiz istekte sayfa veri göstermeden `login.html`/hata mesajına yönlensin.
    2. `reports` tablosu için `anon` SELECT yetkisini kaldır (`AUTH-01`).
    3. `/uploads/` statik sunumunu kaldır; dosyaları `upload_service` üzerinden kimlik doğrulamalı uçtan servis et (`GET /api/uploads/:id/content`, sahiplik/rol kontrolü, `Content-Disposition: attachment` PDF için, `X-Content-Type-Options: nosniff`). Gerekirse kısa ömürlü imzalı URL üret.
    4. Eski URL'lerin (doğrudan `/uploads/...`) 404/401 döndüğünü doğrula; admin medya sayfası (`settings-media.html`) yeni uca geçsin.
  - **Kapsam:** `frontend/report.html`, `frontend/assets/js/report.js`, `frontend/assets/js/reports.js`, `frontend/assets/js/test-results.js`, `upload_service/server.js`, `nginx/default.conf`, `nginx/prod.conf`, `database/02_postgrest_setup.sql` + yeni migration.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Oturumsuz `curl -s "$API_REPORTS.../report.html?id=<uuid>"` → veri içermeyen hata/giriş yönlendirmesi; kaynak HTML'de rapor içeriği yok.
    - [ ] Oturumsuz `GET $API/reports?select=*` → 401/403/boş.
    - [ ] Geçerli psikolog token'ı ile yetkili rapor açılıyor; başka bir psikoloğun/katılımcının raporu → 403.
    - [ ] Oturumsuz `curl -I https://www.selmaogulturk.com/uploads/2026/01/<dosya>.pdf` → 401/403/404; `GET $API/uploads/<id>/content` yetkili token ile dosyayı doğru `Content-Type` ile döndürüyor.

- [ ] **[AUTH-06] `/rpc/login` için hız sınırı ve hesap kilidi**
  - **Mevcut Durum:** `POST /api/rpc/login` sınırsız deneme kabul ediyor; nginx'te `limit_req` yok, DB'de başarısız deneme sayacı/kilit yok. bcrypt maliyeti düşük hesaplar da (`SEC-02`) hızlandırıcı.
  - **Yapılması Gereken:**
    1. nginx'te `limit_req_zone` (ör. `rate=5r/m burst=5 nodelay`) tanımla ve `location = /api/rpc/login` için uygula; Cloudflare tüneli arkasında gerçek istemci IP'sini almak için `real_ip` modülünü `CF-Connecting-IP`/güvenilir proxy'ye göre ayarla (`BUG-06` ile aynı düzeltme).
    2. DB tarafında `login_attempts` (veya `users.failed_login_count` + `locked_until`) ile 5 başarısız denemeden sonra 15 dk kilit; `api.login` içinde kontrol et, başarılı girişte sıfırla.
    3. `429` ve kilit yanıtları kullanıcıya bilgi sızdırmadan (generic) dönsün.
  - **Kapsam:** `nginx/default.conf`, `nginx/prod.conf`, `database/02_postgrest_setup.sql` (`api.login`), yeni migration.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Aynı IP'den 1 dakikada 6. `POST $API/rpc/login` → `429`.
    - [ ] Aynı e-posta için 5 yanlış parola sonrası doğru parola da 15 dk boyunca reddediliyor (kilit mesajı/429); 15 dk sonra çalışıyor.
    - [ ] Farklı IP/mağdur olmayan hesaplar kilitlenmiyor; başarılı giriş sayacı sıfırlıyor.
    - [ ] Cloudflare tüneli üzerinden gelen isteklerde farklı istemciler aynı kovaya düşmüyor (log'da gerçek IP görünüyor).

- [ ] **[AUTH-07] `mail_service` `/send` yetkisinin kısıtlanması**
  - **Mevcut Durum:** `mail_service/server.js:362` `POST /send` `requireAuth` ile herhangi bir `admin`/`psychologist` JWT'sine açık; alıcı, konu ve içerik tamamen istemciden geliyor. Bir psikolog hesabı klinik SMTP'si üzerinden istediği adrese istediği içerikli e-posta gönderebilir (oltalama/spam).
  - **Yapılması Gereken:**
    1. `/send`'i yalnızca `admin` rolüne aç (veya tamamen kaldırıp uygulamadaki tüm akışları sunucu tarafı şablonlara taşı: davet, hatırlatma, sonuç mektubu, şifre sıfırlama).
    2. Gönderim log'una (`email_logs`) `sender_user_id`, rol ve şablon adı yazılsın; serbest metin yalnızca admin tarafından gönderilebilsin.
    3. Alıcı sayısı/eki boyutu sınırlarını dokümante et.
  - **Kapsam:** `mail_service/server.js`, `frontend/assets/js/mail-service.js`, `frontend/admin/email-logs.html`, ilgili admin sayfaları.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `${PSY_TOKEN}` ile `POST $API/mail/send` → 403; mail gitmiyor (SMTP log'unda yok).
    - [ ] `${ADMIN_TOKEN}` ile admin gönderimi çalışıyor ve `email_logs`'a doğru `sender_*` alanlarıyla düşüyor.
    - [ ] Katılımcı akışındaki otomatik e-postalar (şifre sıfırlama, sonuç mektubu, davet/hatırlatma) etkilenmeden çalışıyor.

- [ ] **[AUTH-08] Token iptali (logout-all / şifre değişimi)**
  - **Mevcut Durum:** JWT 24 saat geçerli, `localStorage`'da tutuluyor, iptal mekanizması yok. Şifre değişse/çalınsa bile eski token süresi dolana kadar tüm API'lerde geçerli. `AuthService.signOut()` yalnızca `localStorage`'ı temizliyor.
  - **Yapılması Gereken:**
    1. `users.token_version integer NOT NULL DEFAULT 0` (veya `password_changed_at`) ekle; `api.login` JWT'ye `token_version`/`iat` koy.
    2. PostgREST `db-pre-request` (veya rol/RLS katmanı) her istekte token sürümünü DB ile karşılaştırsın; uyuşmazsa isteği reddetsin (pgcrypto/PLpgSQL ile; `PGRST` hata mesajı sızdırmadan 401 benzeri). Alternatif: süreleri kısalt + `AUTH-01`/`AUTH-03` RPC'lerinde sürüm kontrolü yap.
    3. Şifre değişimi ve `reset_password` işlemleri `token_version`'ı artırsın; admin "oturumları kapat" aksiyonu eklesin.
    4. `api.login` token ömrünü kısalt (≤ 2 saat) ve login yanıtına yenileme akışı gerekmiyorsa yeniden giriş yeterli olsun.
  - **Kapsam:** `database/01_schema.sql`, `02_postgrest_setup.sql`, `16_email_flows.sql` (`reset_password`), yeni migration, `postgrest.conf`, `frontend/assets/js/pg-config.js`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `reset_password` sonrası eski JWT ile `GET $API/rpc/me` veya herhangi bir tablo sorgusu → 401/403.
    - [ ] Admin bir kullanıcı için `token_version`'ı artırdığında o kullanıcının eski token'ı 401 alıyor; yeniden login ile yeni token çalışıyor.
    - [ ] Token süresi dolduğunda (test için `exp` geçmiş token) tüm uçlar 401 döner; frontend kullanıcıyı `login.html`'e yönlendiriyor.

### 🧼 İstemci Tarafı Güvenlik

- [ ] **[SEC-03] XSS kaçışları ve CSP / güvenlik başlıkları**
  - **Mevcut Durum:** `report.js` (19 `innerHTML` kullanımı), `test-results.js` (15), `participants.js`, `settings.js`, `analytics.js`, `admin-dashboard.js` veritabanından gelen değerleri (`report_content`, ad/soyad, değerlendirme metinleri) kaçış olmadan `innerHTML`'e yazıyor. nginx'te `Content-Security-Policy` yok; `X-Frame-Options`, `X-Content-Type-Options`, `Referrer-Policy` var (HSTS Cloudflare'de tanımlanmalı). `report.html` halka açık sayfa olduğundan depolanmış XSS doğrudan oturum çalmaya dönüşebilir (`AUTH-05` ile birlikte değerlendir).
  - **Yapılması Gereken:**
    1. Ortak `escapeHtml()` yardımcısını (`frontend/assets/js/utils` veya mevcut bir paylaşılan dosya; sayfa bazlı script yükleme düzenine uygun yeni bir `frontend/assets/js/html-utils.js`) ekle ve DB'den gelen tüm değerleri `innerHTML` şablonlarına yazmadan önce kaçışla; mümkün olan yerlerde `textContent`/DOM API kullan.
    2. `innerHTML` kullanımlarını gözden geçir: kullanıcı/psikolog kaynaklı alanlar (isim, e-posta, rapor metinleri, soru metinleri, ayar değerleri, dosya adı) kaçışsız kalmasın. `mail-templates.js` içindeki HTML üretimini de kapsa.
    3. nginx'e `Content-Security-Policy` ekle (en az `default-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'self'`; mümkünse `script-src 'self'` — inline script/handler temizliği gerektiriyorsa geçiş planı dokümante edilsin), `Strict-Transport-Security` (Cloudflare/nginx), `Permissions-Policy`. `'unsafe-eval'` kullanma. Gerekli CDN'ler (Bootstrap, FontAwesome, jQuery) CSP'de açıkça listelenir.
    4. `dokumanlar/`'a CSP ve XSS kurallarını not et (`DOC-01`).
  - **Kapsam:** `frontend/assets/js/*.js`, `frontend/admin/**/*.html`, `frontend/assets/js/mail-templates.js`, `nginx/default.conf`, `nginx/prod.conf`, yeni `html-utils.js`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Test kaydı olarak adı `<img src=x onerror=alert(1)>` olan katılımcı oluşturulduğunda `test-results.html`, `participants.html` ve `report.html` sayfaları bu değeri düz metin olarak gösteriyor; konsolda `alert`/hata yok, DOM'da `<img>` oluşmuyor.
    - [ ] Rapor değerlendirme alanına `<script>alert(1)</script>` yazılıp kaydedildiğinde aynı davranış geçerli.
    - [ ] `curl -sI https://www.selmaogulturk.com/ | grep -i content-security-policy` → başlık mevcut ve `script-src` içinde `'unsafe-eval'` yok.
    - [ ] CSP uygulandıktan sonra tüm sayfalar (ana sayfa, test akışı, rapor, admin panel) konsolda CSP ihlali üretmeden çalışıyor.
    - [ ] `grep -rn "innerHTML" frontend/assets/js frontend/admin | wc -l` içinde DB verisi doğrudan kaçışsız yazılan kullanım kalmadı (kod incelemesi + `escapeHtml(` kullanımı ile doğrulanır).

---

## 🟠 P1 — Veri Bütünlüğü ve Hatalar

- [ ] **[BUG-01] KVKK onay sayfasındaki ölü script ve yanlış yönlendirme**
  - **Mevcut Durum:** `frontend/assets/js/kvkk-consent.js` hiçbir HTML tarafından yüklenmiyor (ölü dosya), içinde `window.location.href = 'test/mmpi-test.html'` (böyle bir dizin yok) ve `mmpiKvkkConsent`/`mmpiConsentDate` anahtarları var; canlı `kvkk-consent.html` inline script'i `mmpi-test.html`'e yönlendiriyor ve `kvkkConsent`/`kvkkConsentDate` kullanıyor. `mmpi-storage.js:16-17` ile `kvkkConsent` bekleniyor. Ayrıca `test-devam.html:203-204` devam akışında onayı sormadan `kvkkConsent=true` yazıyor (`KVKK-01`).
  - **Yapılması Gereken:** Ölü `kvkk-consent.js` dosyasını sil veya canlı mantığı oraya taşıyıp `kvkk-consent.html`'den yükle; yönlendirme hedefini `mmpi-test.html` yap; localStorage anahtar adlarını tek bir yerde (`mmpi-storage.js`) sabitle. `test-devam.html`'in onaysız onay yazmasını kaldır; devam akışı KVKK onayını da ister veya kabul edilmiş onay kaydını DB'den doğrular.
  - **Kapsam:** `frontend/assets/js/kvkk-consent.js`, `frontend/kvkk-consent.html`, `frontend/test-devam.html`, `frontend/assets/js/mmpi-storage.js`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `grep -rn "test/mmpi-test.html" frontend/` → 0 sonuç.
    - [ ] KVKK sayfasında onay kutusu işaretlenip devam edildiğinde doğrudan `mmpi-test.html` açılıyor (404 veya ana sayfaya dönüş yok).
    - [ ] Tüm sayfalarda onay anahtarları aynı (`kvkkConsent`, `kvkkConsentDate`); `grep -rn "mmpiKvkkConsent" frontend/` → 0.
    - [ ] `test-devam.html` üzerinden devam eden kullanıcı, onay kaydı yoksa onay sayfasına yönleniyor.

- [ ] **[BUG-02] `pg-config.js` geliştirme API adresi tarayıcıdan erişilemiyor**
  - **Mevcut Durum:** `pg-config.js:10-12` `localhost`/`127.0.0.1` için `apiUrl = 'http://postgrest:3000'` döndürüyor. Bu Docker içi hostname tarayıcıdan çözülemez; PostgREST CORS başlığı da göndermez. `docker-compose-dev.yaml` nginx'i `127.0.0.1:${APP_PORT}`'a publish ettiği için dev stack'te tarayıcı hostname'i `127.0.0.1` olur → tüm API çağrıları başarısız olur. Dokümandaki `python3 -m http.server` akışı da aynı nedenle çalışmaz. `mail-service.js` / `pg-config.js` içindeki `getApiBase` benzeri tabanlar da aynı mantığı kullanıyorsa düzeltilmeli.
  - **Yapılması Gereken:** Varsayılanı aynı-origin `/api` yap (`http://postgrest:3000` yalnızca açık bir ortam değişkeni/`?api=` override'ı ile kullanılabilsin). `window.PG_CONFIG.apiUrl` değerini tek yerden, sayfa yüklenmeden önce override edilebilir hale getir; `mail_service` tabanı için aynı çözümü uygula. `dokumanlar/`'daki localhost talimatlarını güncelle.
  - **Kapsam:** `frontend/assets/js/pg-config.js`, `frontend/assets/js/mail-service.js`, `dokumanlar/ozKurallar.md`, `dokumanlar/PROJECT_INFORMATION.md`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Dev stack `http://127.0.0.1:8080` üzerinden açıldığında Network sekmesindeki API çağrıları `http://127.0.0.1:8080/api/...` adresine gidiyor; `postgrest:3000` çağrısı yok.
    - [ ] Admin login, katılımcı akışı ve admin sayfaları dev stack'te çalışıyor (en az bir uçtan uca duman testi).
    - [ ] `grep -rn "postgrest:3000" frontend/` → 0 sonuç (yalnızca gerekirse yorum/doküman).

- [ ] **[BUG-03] `PG_API.insert()` çoklu kayıtta satır kaybediyor**
  - **Mevcut Durum:** `pg-config.js:395` `_insertData = arr[0]` — `.insert([a, b])` yalnızca `a`'yı gönderir. `upsert` ise diziyi koruyor; tutarsız ve sessiz veri kaybı.
  - **Yapılması Gereken:** `_insertData`'yı dizi olarak saklayıp `then` içinde her zaman dizi gövdesi gönder; tek nesne de `[nesne]` olarak gitsin. Tüm `.insert(...)` çağrılarının davranışını kontrol et (tek elemanlı diziler zaten dizi; düz nesne geçen çağrı varsa sarmala).
  - **Kapsam:** `frontend/assets/js/pg-config.js`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Konsolda `await PG_API.from('question_category').insert([{name:'__t1'},{name:'__t2'}]).select()` sonrası DB'de iki satır var (test sonrası temizle).
    - [ ] Tek nesne ile insert ve tek elemanlı dizi ile insert aynı sonucu veriyor.
    - [ ] `grep -rn "\.insert(" frontend/` çağrıları gözden geçirildi; kırılan çağrı yok.

- [ ] **[BUG-04] `.single()` / `.maybeSingle()` semantiği ve hata nesneleri**
  - **Mevcut Durum:** `pg-config.js:384` `_single` sadece ilk satırı döndürüyor; 0 satırda `null` + `error: null`, birden fazla satırda hata yok. Gerçek PostgREST `.single()` (`Accept: application/vnd.pgrst.object+json`) 0/çok satırda 406 döner. `_fetch` hataları düz metin (string) döndürüyor; çağrı yerleri `error.message` mi `error` string mi belirsiz (ör. `report.js` `console.error('... error')`). Bu, hataların sessizce yutulmasına ve ilk satırın yanlışlıkla "tek kayıt" sanılmasına yol açar.
  - **Yapılması Gereken:**
    1. `.single()` gerçek PostgREST tek-nesne başlığını kullanacak şekilde 0 veya >1 satırda hata üretsin; `.maybeSingle()` 0 satırda `data: null, error: null`, >1 satırda hata dönsün.
    2. `_fetch` hatayı normalize edilmiş bir nesne olarak döndürsün: `{ message, code, details, hint }` (PostgREST JSON gövdesi parse edilebiliyorsa ondan, değilse `{ message: text }`).
    3. Tüm mevcut `.single()`/`.maybeSingle()` çağrı yerlerini gözden geçir; "kayıt olmayabilir" bekleyen yerleri `.maybeSingle()` yap (ör. TCKN lookup, KVKK id=1, `page_permissions`).
    4. Çağrı yerlerinde hata gösterimini string/nese uyumlu hale getir (ortak `errorMessage(err)` yardımcısı).
  - **Kapsam:** `frontend/assets/js/pg-config.js`, tüm `.single()` / `error` kullanan js dosyaları.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] 0 satır dönen bir `.single()` → `error` dolu; `data` yok; ana akışlarda "bulundu" gibi devam edilmiyor.
    - [ ] 2 satır dönen bir `.single()` → `error` dolu.
    - [ ] `.maybeSingle()` 0 satırda `data: null, error: null`; 1 satırda satırı döndürüyor.
    - [ ] PostgREST hata gövdesi (ör. 42501/23505) çağırana `error.code` ve `error.message` olarak ulaşıyor; `console.error(err)` anlamlı çıktı veriyor.
    - [ ] Tüm admin sayfaları ve katılımcı akışı regresyonsuz çalışıyor.

- [ ] **[BUG-05] Katılımcı başına tek aktif test garantisi**
  - **Mevcut Durum:** `mmpi-test.js:838` aktif testi (`status IN ('started','in_progress')`) JS ile en son kaydı seçerek buluyor; eşzamanlı iki sekme/cihaz aynı anda kayıt oluşturabiliyor (orphan satırlar), devam (resume) rastgele birine bağlanabiliyor. DB'de tekillik kısıtı yok.
  - **Yapılması Gereken:** `test_results` üzerinde kısmi tekil indeks `CREATE UNIQUE INDEX ... ON test_results(participant_id) WHERE status IN ('started','in_progress')` (veya `session_code` tekil). Kaydetme yolu: önce mevcut aktif kaydı güncelle/upsert; 409 çakışmasında yeniden oku ve güncelle (iki sekme aynı anda kaydettiğinde tek satır kalsın). `current_index`/`test_answers` birleştirme kuralını dokümante et (son yazan kazanır veya en ileri index kazanır — karar ver ve uygula).
  - **Kapsam:** yeni migration, `frontend/assets/js/mmpi-test.js`, `frontend/test-devam.html`, `frontend/assets/js/test-config.js` (gerekiyorsa).
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Aynı `participant_id` için `status IN ('started','in_progress')` olan satır sayısı hiçbir koşulda > 1 değil (indeks varlığı `pg_indexes`'te doğrulanır).
    - [ ] İki sekmede aynı anda "Kaydet ve Çık"/otomatik kayıt tetiklendiğinde DB'de tek aktif satır var; her iki sekme de hata vermeden devam ediyor.
    - [ ] `test-devam.html` ile TCKN + oturum kodu girildiğinde kullanıcı en güncel ilerlemesine dönüyor.

- [ ] **[BUG-06] Şifre sıfırlama hız sınırının proxy arkasında çalışması**
  - **Mevcut Durum:** `mail_service/server.js:541` (`/password-reset/request`) hız sınırını `req.ip` + e-posta ile tutuyor. `AUTH-06`'daki gibi, nginx/Cloudflare arkasında `req.ip` nginx konteyner IP'si olabilir; bu durumda tüm kullanıcılar aynı IP'yi paylaşır (per-email sınır korunur ama IP bazlı koruma yok) ve bellek içi sayaç yeniden başlatmada sıfırlanır. `app.set('trust proxy', 1)` yok.
  - **Yapılması Gereken:** `mail_service` ve `upload_service` Express uygulamalarına güvenilir proxy ayarını ekle (`trust proxy`), gerçek istemci IP'sini doğrulanmış `X-Forwarded-For`'dan al; sınırı hem IP hem e-posta bazlı ve (tercihen) DB tabanlı kalıcı sayaçla uygula. Aynı düzeltmeyi `nginx` `real_ip` ayarıyla uyumlu yap (`AUTH-06`).
  - **Kapsam:** `mail_service/server.js`, `upload_service/server.js`, `nginx/default.conf`, `nginx/prod.conf`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Aynı e-posta için 1 dk içinde 5'ten fazla istek → 429.
    - [ ] Aynı istemci IP'sinden farklı e-postalarla aşırı istek → IP sınırı devreye giriyor; farklı istemciler birbirini etkilemiyor (Cloudflare tüneli üzerinden test log'da ayrı IP'ler görünüyor).
    - [ ] Servis yeniden başlatıldıktan sonra sayaç/kilit sıfırlanmıyor (DB tabanlıysa) veya davranış dokümante edildi.

- [ ] **[BUG-07] `setup_runner` komut enjeksiyonu ve yetkisiz uçlar**
  - **Mevcut Durum:** `database/setup_runner.js` SQL'i `spawn('psql', [...], { shell: true })` ile ve tek `-c` argümanına gömerek çalıştırıyor; `/execute` gövdesindeki/üretilen SQL kabuk yorumlamasına açık. `/execute`, `/reset`, `/execute/migrations` HTTP uçları hiçbir kimlik doğrulaması istemiyor. Dev nginx bunları 127.0.0.1'e proxy'liyor (dışarıya kapalı) ve prod nginx proxy'lemiyor; ancak `setup_runner` `backend-network` içinde herhangi bir konteynerden erişilebilir (ör. ele geçirilmiş bir sidecar). `restart: unless-stopped` ile sürekli açık.
  - **Yapılması Gereken:**
    1. `spawn`'da `shell: true` kaldır; SQL'i `-f` dosyası veya `stdin` üzerinden geçir (`psql -v ON_ERROR_STOP=1 -X -q`), argümanları `spawn('psql', args, { shell: false })` ile ver; kullanıcı girdisini SQL'e string birleştirmeyle koyma.
    2. Uçlara `SETUP_TOKEN` (ortam değişkeni, `init.sh --generate` üretsin) zorunluluğu ekle; token yoksa 401; token yalnızca loopback veya açık endpoint değilse kabul etme.
    3. Prod'da `setup_runner`'ı tek seferlik (`profiles: [setup]` veya `restart: "no"`) hale getirmeye değerlendir; sürekli ayakta kalması gerekmiyorsa kaldır (`INFRA-02`'deki migration runner ile birlikte).
    4. `/reset` ayrıca açık onay parametresi (`confirm=RESET`) olmadan çalışmasın; dev'de bile yanlışlıkla tüm veriyi silmesin.
  - **Kapsam:** `database/setup_runner.js`, `docker-compose-dev.yaml`, `docker-compose-prod.yaml`, `scripts/init.sh`, `scripts/init-db.sh`, `nginx/default.conf`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `grep -n "shell: true" database/setup_runner.js` → 0.
    - [ ] Token'sız `curl -X POST http://127.0.0.1:3098/execute` → 401; yanlış token → 401/403.
    - [ ] Enjeksiyon denemesi (ör. SQL metninde `; touch /tmp/pwned` veya `$(...)`) dosya oluşturmuyor, psql argümanı olarak literal kalıyor.
    - [ ] `/reset` yalnızca `confirm=RESET` (ve geçerli token) ile çalışıyor.
    - [ ] Dev `setup_runner` uçları nginx'ten hâlâ erişilebilir (token ile) veya artık gerekmiyorsa kaldırıldı; `scripts/init-db.sh` doğru yeni uçlarla güncellendi.

---

## 🟣 KVKK ve Veri Yaşam Döngüsü

- [ ] **[KVKK-01] KVKK onayının sürüm ve zaman damgasıyla kalıcı saklanması**
  - **Mevcut Durum:** Onay yalnızca tarayıcıda `localStorage`'a yazılıyor (`kvkkConsent`, `kvkkConsentDate`); DB'de katılımcıya bağlı hiçbir onay kaydı yok (`participants` tablosunda onay kolonu yok, `kvkk` tablosu yalnızca metin tutuyor). `test-devam.html` onayı sormadan `kvkkConsent=true` yazıyor (`BUG-01`). Metin değiştiğinde hangi sürümün kabul edildiği kanıtlanamaz.
  - **Yapılması Gereken:**
    1. `kvkk` tablosuna sürüm (`version integer` veya `updated` tabanlı sürümleme) ekle; metin değişince yeni sürüm oluşsun (eski sürümler geçmişte kalsın; silinmesin).
    2. Yeni tablo `participant_consents` (id, participant_id FK, kvkk_id, kvkk_version, accepted_at timestamptz default now(), ip_hash/user_agent özeti isteğe bağlı, created) veya `participants` üzerinde `kvkk_version`, `kvkk_accepted_at` + `kvkk_id`. Onay katılımcı oluşturulurken/sunucu RPC'siyle (`AUTH-01`) atomik kaydedilsin; istemci localStorage'dan gelen "onaylı" bilgisine güvenilmesin.
    3. `test-devam.html` akışında da geçerli onay kaydı yoksa onay sayfası zorunlu olsun.
    4. Admin panelde (ör. katılımcı detayında) onay sürümü ve tarihi görünsün.
  - **Kapsam:** yeni migration (`kvkk` sürümleme, `participant_consents`), `frontend/kvkk-consent.html`, `frontend/assets/js/kvkk-consent.js`/`personal-info.js`, `test-devam.html`, `mmpi-test.js`, `frontend/admin/` katılımcı detayı.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Onay verilip test başlatıldığında DB'de `participant_consents` (veya eşdeğeri) satırı var: `participant_id`, `kvkk_version`, `accepted_at` dolu.
    - [ ] Onay kutusu işaretlenmeden hiçbir akış (yeni veya devam) test sayfasına geçemiyor; localStorage manipülasyonu yetmiyor (sunucu kaydı yoksa reddediliyor).
    - [ ] KVKK metni güncellenip yeni sürüm oluşturulduğunda eski onay kayıtları eski sürümü koruyor; yeni katılımcılar yeni sürümle kaydediliyor.
    - [ ] Katılımcı detay ekranında onay sürümü/tarihi görünüyor.

- [ ] **[KVKK-02] Veri saklama süresi, silme ve soft-delete akışı (`BE-01` ile birleşik)**
  - **Mevcut Durum:** `participants`/`test_results`/`reports` için silme (severity) veya saklama politikası yok; `Bekleyen Görevler` içindeki `BE-01` (soft delete) henüz yapılmamış. Admin panelde katılımcı silme yolları ve yedeklerde veri ömür boyu kalıyor. `test_results.participant_id` FK'sı `ON DELETE SET NULL` (satır anonim kalıyor), `reports` `participant_id` benzer.
  - **Yapılması Gereken:**
    1. `participants.deleted_at timestamptz` ekle (soft delete); tüm listeleme/analitik/sorgular varsayılan olarak `deleted_at IS NULL` filtrelesin (RLS veya RPC katmanında merkezi).
    2. Admin panelde "katılımcıyı sil" aksiyonu: soft delete + ilişkili `test_results`/`reports` erişiminin kapatılması; silinen katılımcının raporu/bağlantısı 404.
    3. Saklama politikası: ör. tamamlanan testler için N yıl (dokümante edilmesi gereken klinik yasal süre; varsayılan 10 yıl veya işletme kararı) sonrası anonimleştirme/silme; yedeklerde saklama ile uyumlu retansiyon (`BACKUP_RETENTION_DAYS`) notu.
    4. Gerçek (hard) silme için yetkili bir bakım betiği/job (`scripts/retention.js` veya RPC) ve `delete` öncesi log.
    5. Yayınlanan gizlilik metni (`frontend/gizlilik.html`, `kvkk`) ile politikayı uyumlu hale getir.
  - **Kapsam:** yeni migration, `frontend/assets/js/participants.js`, `frontend/assets/js/analytics.js`, `frontend/admin/` ilgili sayfalar, `frontend/assets/js/reports.js`, `dokumanlar/`, `scripts/`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Silinen katılımcı admin listelerinde/analitikte/arama sonuçlarında görünmüyor; `GET` ile detayı/raporu erişilemiyor.
    - [ ] Silinen katılımcının `deleted_at` dolu; `test_results`/`reports` kayıtları erişilemez/anonimleştirilmiş durumda (politikaya göre).
    - [ ] Saklama job'ı test ortamında kurgusal eski tarihli kayıtları silmiş/anonimleştirmiş; çalışma log'lanıyor.
    - [ ] Gizlilik metni ve dokümantasyon saklama süresini ve silme hakkını anlatıyor.

- [ ] **[KVKK-03] Yönetici işlemleri için değiştirilemez denetim kaydı (audit log)**
  - **Mevcut Durum:** Yalnızca giden e-postalar (`email_logs`) kaydediliyor; kullanıcı/rol/parola değişiklikleri, rapor düzenlemeleri, katılımcı silme, ayar değişiklikleri iz bırakmıyor. Tıbbi kayıt niteliğindeki raporların kim tarafından ne zaman değiştirildiği kanıtlanamaz.
  - **Yapılması Gereken:** `audit_logs` tablosu (id, actor_user_id, actor_role, action, entity, entity_id, summary/değişen alanlar, ip_hash, created timestamptz default now()) oluştur; kritik işlemlerde kayıt at (RPC/trigger ile): kullanıcı oluşturma/güncelleme/silme/rol değişikliği, parola sıfırlama, rapor kaydetme/silme, katılımcı silme, ayar değişiklikleri. Tabloya `authenticated`/`anon` için yalnızca `SELECT` (yalnızca admin rolü) ver, `UPDATE`/`DELETE` yasak olsun (append-only; ileride trigger ile engellenebilir). Admin panelde salt-okunur görüntüleme sayfası ekle (`page_permissions` kaydıyla) — istenirse en azından SQL/CLI raporu.
  - **Kapsam:** yeni migration, ilgili RPC/trigger'lar, `database/02_postgrest_setup.sql` (gerekirse), `frontend/admin/` yeni `audit-logs` sayfası veya raporlama, `nginx` route.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Kullanıcı rolü değiştirildiğinde `audit_logs`'a actor, hedef kullanıcı, eski/yeni değer ve zaman damgasıyla satır düşüyor.
    - [ ] Rapor kaydetme/silme ve katılımcı silme işlemleri loglanıyor.
    - [ ] `audit_logs` üzerinde yazma yetkisi API'den (anon/authenticated/psikolog) mümkün değil; yalnızca admin okuyabiliyor (veya yalnızca DB sahibi okuyor).
    - [ ] Log kaydı silinemiyor/değiştirilemiyor (test: `UPDATE/DELETE` denemesi yetki hatası; ya da trigger reddediyor).

- [ ] **[KVKK-04] TCKN ve kişisel verilerin ekranda maskelenmesi**
  - **Mevcut Durum:** `participants.js`, `test-results.js`, `analytics.js` ve dışa aktarımlar TCKN/ad/soyadı tam gösteriyor; TCKN veritabanında düz metin. `AUTH-01` sonrası erişim daralsa bile gereksiz ifşa (omuz sörfü/ekran görüntüsü) riski sürüyor.
  - **Yapılması Gereken:**
    1. Liste/özet ekranlarında TCKN'yi maskele (`123******21`); tam değer yalnızca yetkili detay ekranında "göster" aksiyonuyla görünsün ve bu görüntüleme `audit_logs`'a yazılsın.
    2. CSV/PDF dışa aktarımlarında maske uygula; tam veri dışa aktarma yalnızca admin + log'lu olsun.
    3. TCKN doğrulamasını istemci tarafında `personal-info.js`'de koru (11 hane, algoritma) ama sunucuda da `CHECK`/RPC doğrulaması olsun; `tc_no` yalnızca gerektiğinde tam dönsün (RPC projeksiyonu).
  - **Kapsam:** `frontend/assets/js/participants.js`, `test-results.js`, `analytics.js`, `reports.js`, `pdf-utils.js`, `frontend/admin/` ilgili sayfalar, `database/02_postgrest_setup.sql` RPC'leri.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Katılımcı listesi, test sonuçları, analitik ve dışa aktarımlarda TCKN maskeli; kaynak HTML/network yanıtında tam TCKN yok (yetkisiz/toplu görünümlerde).
    - [ ] Tam TCKN yalnızca yetkili detay aksiyonundan alınabiliyor; bu aksiyon `audit_logs`'a yazılıyor.
    - [ ] Geçersiz TCKN girişi hem istemci hem sunucu tarafından reddediliyor.

---

## 🔵 P2 — Altyapı, Test, Operasyon ve Dokümantasyon

- [ ] **[INFRA-01] CI hattı**
  - **Mevcut Durum:** `.github/workflows/` boş. Linter/formatter/test yok. `scripts/update.sh` üretimde `git pull` + `docker compose up -d --build` yapıyor; hiçbir kontrol kapısı yok. Bu, `SEC-01` sonrası en riskli süreç kombinasyonu.
  - **Yapılması Gereken:** GitHub Actions (`.github/workflows/ci.yml`):
    1. `node --check` tüm `frontend/**/*.js` ve `mail_service/*.js`, `upload_service/*.js`, `database/setup_runner.js` dosyaları için.
    2. `shellcheck scripts/*.sh` ve `database` script'leri.
    3. `gitleaks` (secret taraması).
    4. SQL doğrulama: ephemeral `postgres:15` service container + `00_create_anon.sql` + tüm `database/NN_*.sql` sırayla `psql -v ON_ERROR_STOP=1` ile uygulanır; sonunda `schema_migrations` sayısı/şema kontrolü.
    5. `TEST-01` Playwright duman testi (docker compose dev stack veya servisler) — en az login + katılımcı akışı.
    6. `main` dalına doğrudan push'u kapat, PR + passing check zorunlu kıl (branch protection). `scripts/update.sh` yalnızca `main` yeşilse/elle onayla çalışsın veya otomatik tetiklemeyi kaldır.
  - **Kapsam:** `.github/workflows/ci.yml`, `scripts/update.sh`, repo ayarları (branch protection).
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] PR açıldığında CI tetikleniyor; sahte bir sözdizimi hatası/secret eklenmesi işi kırmızıya çeviriyor.
    - [ ] `main` üzerinde son iş yeşil; branch protection "require status checks" aktif.
    - [ ] CI, `docker compose` gerektiren testleri host runner'da (Docker mevcut) çalıştırıyor; süre makul (< 10 dk).
    - [ ] `scripts/update.sh` başarısız CI'ya rağmen deploy etmiyor veya otomatik tetikleme kaldırılmış.

- [ ] **[INFRA-02] Migration sürüm takibi ve `setup_runner` sadeleştirmesi**
  - **Mevcut Durum:** `NN_*.sql` dosyaları `setup_runner` tarafından her seferinde baştan uygulanıyor (`IF NOT EXISTS` ile idempotent). Uygulanan sürümü kaydeden tablo yok, dosya başına transaction garantisi belirsiz, `psql` çağrıları `shell:true` (bkz. `BUG-07`). `database/00_postgrest_setup.sql` içeriği `02_postgrest_setup.sql`'in eski kopyası (senkron değil). `init-db.sh` `/execute/00`, `/execute/02`, `/execute/migrations` uçlarına bağımlı.
  - **Yapılması Gereken:**
    1. `schema_migrations (version text PRIMARY KEY, applied_at timestamptz DEFAULT now())` tablosu; runner yalnızca kayıtlı olmayan `NN_*.sql` dosyalarını sırayla uygulasın, her dosyayı tek transaction'da (`psql -1 -v ON_ERROR_STOP=1`) çalıştırsın, başarıda version kaydetsin, hatada geri alsın.
    2. `00_postgrest_setup.sql`'i sil; `00_create_anon.sql` gerçek bootstrap olarak kalsın.
    3. Runner'ı `shell:false` ve dosya/stdin tabanlı çalışacak şekilde yeniden yaz (`BUG-07` ile birlikte); yeni migration'ların her biri için `down` script politikası tanımla (zorunlu değilse dokümante et).
    4. `init-db.sh`/`init.sh` ve `dokumanlar/PROJECT_INFORMATION.md`'yi yeni akışa göre güncelle.
  - **Kapsam:** `database/setup_runner.js`, `database/00_postgrest_setup.sql` (sil), yeni `database/18_schema_migrations.sql` veya runner bootstrap SQL'i, `scripts/init-db.sh`, `scripts/init.sh`, `database/database_tables.md`, `dokumanlar/`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] Boş DB'de ilk kurulumda tüm migration'lar uygulanıyor ve `SELECT version FROM schema_migrations ORDER BY version` tüm dosyaları listeliyor.
    - [ ] İkinci kez `/execute/migrations` çalıştırıldığında hiçbir dosya tekrar uygulanmıyor (log/satır sayısı değişmiyor).
    - [ ] Kasıtlı hatalı bir migration dosyası eklendiğinde işlem geri alınıyor; DB yarım kalmıyor; önceki migration'lar etkilenmiyor.
    - [ ] `database/00_postgrest_setup.sql` repoda yok; `grep -rn "00_postgrest_setup" . --exclude-dir=.git` yalnızca tarihsel not/doküman atıfları.
    - [ ] `scripts/init-db.sh` yeni runner ile çalışıyor.

- [ ] **[INFRA-03] Yedeklerin geri yükleme tatbikatı ve offsite kopya**
  - **Mevcut Durum:** `db_backup` sidecar `pg_dump` ile `./backups`'a yazıyor (varsayılan `BACKUP_CRON=0 3 * * *`, 14 gün retention). `scripts/backup-s3.sh` opsiyonel (`BACKUP_BUCKET` boşsa kapalı). `scripts/restore.sh` var ama düzenli test edildiğine dair kayıt yok; `pg_restore` sonrası rollerin/`anon` grants'in kaybolduğu biliniyor (`init-db.sh` gerekiyor) — bu bilgi dokümante ama tatbikat yok. Tek host 2 GB, tek disk.
  - **Yapılması Gereken:**
    1. `scripts/restore-test.sh` ekle: en son yedeği geçici bir postgres konteynerine restore eder, `init-db.sh`/grant onarımını uygular, kritik tabloların (`users, participants, test_results, questions, task_definitions`) satır sayılarını kaynak özetle karşılaştırır, başarıda 0 döner.
    2. Prod'da offsite kopyayı zorunlu kıl (`BACKUP_BUCKET` boşsa başlatmayı uyarıyla reddet veya dokümante edilmiş alternatif hedef); S3 yüklemesini sha256/çıkış koduyla doğrula, yükleme hatasında log + alarm.
    3. Aylık tatbikat takvimi ve runbook'u `dokumanlar/`'a yaz; `restore.sh` prosedürünü bu tatbikatla doğrula.
    4. Yedek dosyalarının izinlerini kısıtla (`chmod 600` / dizin 700), şifreleme değerlendir.
  - **Kapsam:** `scripts/backup-sidecar.sh`, `scripts/backup-s3.sh`, `scripts/restore.sh`, yeni `scripts/restore-test.sh`, `dokumanlar/AWS_DEPLOY.md` veya yeni runbook.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `bash scripts/restore-test.sh` (veya `docker compose run ...`) yeşil: yedekten restore edilen DB'de uygulama login ve temel sorgular çalışıyor, satır sayıları raporla eşleşiyor.
    - [ ] `backups/` son dosyası geçerli `pg_restore --list` çıktısı veriyor; 14 günden eski yedekler otomatik siliniyor (test: eski tarihli sahte dosya).
    - [ ] `BACKUP_BUCKET` ayarlıyken yükleme başarısı doğrulanıyor (S3'te nesne + checksum); yükleme hatası log'da görünüyor.
    - [ ] Runbook'ta geri yükleme adımları (roller/`init-db.sh` dahil) adım adım ve güncel.

- [ ] **[INFRA-04] Sağlık kontrolleri, izleme ve `max-rows` sınırı**
  - **Mevcut Durum:** `db_backup`, `upload_service`, `mail_service` için healthcheck yok; `nginx` `depends_on: service_started`. `postgrest.conf`'da `max-rows` yorumlu (sınırsız) — `GET /api/test_results?select=*` tek istekte tüm tabloyu çekebilir. `/metrics`, log toplama, disk/DB doluluk uyarısı yok; `/health` uçları var ama izleyen yok.
  - **Yapılması Gereken:**
    1. `upload_service` ve `mail_service`'e (zaten `/health` var) docker healthcheck ekle; compose'da `depends_on: condition: service_healthy` yap.
    2. `postgrest.conf`'da `max-rows = 1000` aç (veya `db-max-rows`); büyük listeler için sayfalama zaten kullanılıyor mu kontrol et (analitik gibi yerlerde).
    3. Basit izleme: host disk/DB boyut/Cron/backup çıkışı için uyarı (ör. curl ile webhook veya lightweight exporter); `logs/` rotasyonu.
    4. Docker log driver limiti (`json-file` max-size/max-file) ekle.
  - **Kapsam:** `docker-compose*.yaml`, `postgrest.conf`, `scripts/backup-sidecar.sh`, `upload_service/Dockerfile`, `mail_service/Dockerfile`, `dokumanlar/AWS_DEPLOY.md`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `docker inspect --format '{{.State.Health.Status}}' selma_upload_service selma_mail_service` → `healthy`; `DEPENDS_ON` sağlık koşuluyla başlıyor.
    - [ ] `curl -s "$API/test_results?select=id" | jq length` → ≤ 1000.
    - [ ] DB durdurulduğunda `mail_service`/`upload_service` healthcheck'i `unhealthy` oluyor; nginx hata sayfası/502 veriyor.
    - [ ] Log konfigürasyonunda boyut limiti var; `docker compose logs` diski sınırsız doldurmuyor.

- [ ] **[TEST-01] Uçtan uca duman testi (Playwright)**
  - **Mevcut Durum:** `dokumanlar/ozKurallar.md` `tests/` altında Playwright (Chromium, headless) paketi olduğunu söylüyor; repoda `tests/` yok, yalnızca `frontend/tests/status.sh` (üretime vuran, kimlik bilgisi gömülü manuel betik) var. Otomatik regresyon koruması yok.
  - **Yapılması Gereken:** `tests/` altında Playwright kurulumu (`package.json`, `playwright.config.js`, `tests/e2e/*.spec.js`); testler docker compose dev stack'ine karşı çalışsın (baseURL env'den):
    1. Ana sayfa ve statik sayfalar yükleniyor; admin login/logout.
    2. Katılımcı akışı: `testebasla → personal-info → kvkk → test (birkaç soru) → Kaydet ve Çık → test-devam ile devam → tamamla → rapor`.
    3. Yetki: psikolog rolünün admin sayfasına erişememesi; admin sayfalarının yüklenmesi.
    4. `report.html` yetkisiz erişimde veri göstermemesi.
    Test verileri/hesapları env'den (CI'da setup migration'larının oluşturduğu test kullanıcıları); üretim URL'i varsayılan olmaktan çıkarılsın.
  - **Kapsam:** `tests/`, `package.json` (test klasöründe; kökte değil), `.github/workflows/ci.yml`, `scripts/smoke-test.sh` (eski `status.sh` yerine).
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `npx playwright test` local dev stack'te yeşil; `tests/` altında en az yukarıdaki 4 senaryo var.
    - [ ] CI'da test adımı çalışıyor ve bilerek bozulan bir akışta kırmızıya dönüyor.
    - [ ] Testler hiçbir üretim URL'i/kimlik bilgisi içermiyor (`grep -rn "selmaogulturk.com\|admin123" tests/` → 0).
    - [ ] `ozKurallar.md`'deki `tests/` açıklaması gerçekle uyumlu (`DOC-01`).

- [ ] **[DOC-01] Kök README ve dokümantasyon tutarlılığı**
  - **Mevcut Durum:** Kökte `README.md` yok; ilk kurulum bilgisi `dokumanlar/` geneline dağılmış. Bilinen tutarsızlıklar:
    - `ozKurallar.md`: Redis'ten ve `postgres_db` / `postgrest` container adlarından bahsediyor (gerçekte yok: `selma_db`, `selma_api`, nginx `selma_onyuz`); `db_backup`/`upload_service`/`mail_service` hiç anılmıyor.
    - `PROJECT_INFORMATION.md`: "e2e" servisi compose'da yok; "rapor URL parametresi almaz" deniyor ama `report.js` `?id=` istiyor; `maxDontKnowAnswers` 10 ↔ 15 çelişkisi; soru sayısı 566 ↔ 567.
    - `TODO.md`: TypeScript/Python/C# DTO/Backend User modeli ifadeleri (bu projede yok); `DB-01` tanımındaki "enum" ve tablo hedefi netleşmeli (PostgreSQL enum mu, referans tablo mu?).
    - `tasks/` ve `docs/` boş dizinler; `belgeler/` içindeki SQL'ler `database/` ile çakışıyor (`04_data.sql`).
    - `dokumanlar/PROJECT_INFORMATION.md` `db_backup`/şifre sıfırlama/`email_logs` akışını kısmen anlatıyor; `docs/` boş.
  - **Yapılması Gereken:**
    1. Kökte `README.md`: proje özeti, mimari şeması (nginx → PostgREST/sidecars/static), roller, hızlı kurulum (`cp env.example .env`, `scripts/init.sh --dev`, `docker compose up -d --build`), admin panel girişi, test komutları, yedek/geri yükleme özeti, güvenlik notları (RLS/RPC mimarisi `AUTH-01` sonrası güncel).
    2. `ozKurallar.md` ve `PROJECT_INFORMATION.md`'yi gerçek duruma göre düzelt (container adları, servis listesi, rapor `?id=` akışı, e2e servisi iddiasını kaldır, sayı tutarlılığı, `maxDontKnowAnswers` tek değer).
    3. `TODO.md`'deki `DB-01`/`BE-01`/`FE-01` ifadelerini mevcut mimariye (PostgREST + vanilla JS) uyarlanmış haliyle netleştir.
    4. Boş `docs/` ve `tasks/` dizinlerini kaldır veya ne için olduklarını belgeleyen `.gitkeep`/README koy; `belgeler/README.md` buradaki SQL'lerin çalışma zamanı kaynağı olmadığını belirtsin (bkz. `DOC-02`).
  - **Kapsam:** `README.md` (yeni), `dokumanlar/*`, `docs/`, `tasks/`, `belgeler/README.md`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `README.md` mevcut; sıfırdan klonlayan biri adımları takip ederek dev stack'i ayağa kaldırıp giriş yapabiliyor (bir kez gerçekten denendi).
    - [ ] Yok olan servis/isimler için `grep -rn "redis\|postgres_db\|\"postgrest\"" dokumanlar/ README.md` → 0 (kasıtlı tarihsel notlar hariç).
    - [ ] `report.html?id=` akışı, `maxDontKnowAnswers=10`, 566 soru, container adları, `db_backup`/`upload_service`/`mail_service` dokümanlarda tutarlı.
    - [ ] `TODO.md`'de var olmayan TypeScript/DTO gerektiren kabul kriteri kalmadı (veya açıkça "uygulanamaz" notuyla işaretlendi).

- [ ] **[DOC-02] Depo temizliği (`status.sh`, `belgeler`, `00_postgrest_setup`, ölü dosyalar)**
  - **Mevcut Durum:**
    - `frontend/tests/status.sh` üretime karşı çalışan, kimlik bilgisi gömülü, eski container adlarını (`^postgres$`, `^postgrest$`, `^webserver$`) arayan bir betik; prod'da yanlış sonuç verir, ayrıca `frontend/tests/index.html` ne işe yaradığı belirsiz bir dosya (test sayfası mı?).
    - `database/00_postgrest_setup.sql` eski kopya (`INFRA-02` ile silinecek).
    - `frontend/assets/js/kvkk-consent.js` ve muhtemelen başka ölü script'ler.
    - `belgeler/` altındaki SQL'ler (`create_page_content_table.sql`, `mmpi_interpretations_insert.sql`, `questions_insert.sql`, `scoring_keys_insert.sql`, `t_score_norms_insert.sql`, ...) `database/` içeriğinin ya eski kopyası ya da kaynağı belirsiz; hangisinin güncel olduğu karışıklık yaratıyor.
    - `gelistirici/Dockerfile` bir OpenCode geliştirme konteyneri (proje kodu değil) — repoda tutulacaksa amacı belgelenmeli.
  - **Yapılması Gereken:**
    1. `status.sh`'i `scripts/smoke-test.sh` olarak taşı veya `TEST-01` kapsamında emekliye ayır; üretim URL/kimlik bilgisi gömülü olmasın; container adları doğru olsun veya betik docker compose service adlarını kullansın. `frontend/tests/` klasörünün gereksiz içeriğini kaldır (kullanılıyorsa `TEST-01` altına al).
    2. `belgeler/` içeriğini `belgeler/arsiv/` altına taşı veya `database/` ile tek kaynak haline getir; `belgeler/README.md` her dosyanın durumunu ("tarihsel, çalışma zamanında kullanılmaz" / "güncel") listeler.
    3. `00_postgrest_setup.sql` sil (bkz. `INFRA-02`).
    4. Ölü JS dosyalarını (`kvkk-consent.js` vb.) tespit et: her `frontend/assets/js/*.js` dosyasının en az bir HTML'de `script src` ile yüklendiğini doğrulayan bir kontrol (CI'ya küçük bir grep/Node betiği) ekle; kullanılmayanları sil.
    5. `gelistirici/Dockerfile` için `gelistirici/README.md` ekle veya kaldır; `.gitignore`'daki `docker-compose.yaml` ignore kuralının nedenini README'de açıkla.
  - **Kapsam:** `frontend/tests/`, `scripts/`, `belgeler/`, `database/00_postgrest_setup.sql`, `frontend/assets/js/`, `gelistirici/`, `.github/workflows/ci.yml`.
  - **Kabul Kriterleri (OK sayılır eğer):**
    - [ ] `grep -rn "admin123\|selmaogulturk.com" scripts/ frontend/tests/ 2>/dev/null` → 0 (testlerde env tabanlı URL).
    - [ ] `frontend/assets/js/` altında hiçbir HTML tarafından yüklenmeyen `.js` dosyası yok (veya liste bilinçli bir istisna dosyasında).
    - [ ] `belgeler/README.md` mevcut ve her SQL dosyasının güncellik durumunu belirtiyor.
    - [ ] `database/00_postgrest_setup.sql` silindi.
    - [ ] CI'daki ölü script/JS kontrolü yeşil.

---

## 📋 Bekleyen Görevler (Backlog)

### 🗄️ Veritabanı & Arka Yüz (Backend)
- [ ] **[BE-01] Kullanıcı Silme İşlemi (Soft Delete)**
  - Users tablosuna `deleted_at` ekle, hard-delete yerine soft-delete uygula.
  - **Not:** Bu madde `KVKK-02` (katılımcı verisi saklama/silme) ile birlikte tek silme politikası altında ele alınmalıdır; kapsam `users` + `participants` için genişletilsin.

### 🎨 Ön Yüz (Frontend)
- [ ] **[FE-01] Profil Sayfasında Cinsiyet Alanını Güncelleme**
  - `[DB-01]` bittikten sonra frontend formundaki select-box seçeneklerini yeni enum yapısıyla eşitle.

---

## ✅ Tamamlananlar (Done)
- [x] **[SETUP-01]** Proje iskeletinin ve veritabanı bağlantısının kurulması.
