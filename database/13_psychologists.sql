-- Migration: structured psychologist profiles + psychologist page content
-- Adds the psychologists table used by the public "Psikologlarımız" pages
-- and seeds the current profile of Psk. Selma Oğultürk.

CREATE TABLE IF NOT EXISTS public.psychologists (
    id SERIAL PRIMARY KEY,
    slug VARCHAR(100) UNIQUE NOT NULL,
    full_name VARCHAR(255) NOT NULL,
    title_prefix VARCHAR(50) DEFAULT 'Psk.',
    headline VARCHAR(255) DEFAULT '',
    profile_headline VARCHAR(255) DEFAULT '',
    sidebar_tagline VARCHAR(255) DEFAULT '',
    photo_url TEXT DEFAULT '',
    card_summary TEXT DEFAULT '',
    card_badges TEXT DEFAULT '',
    about TEXT DEFAULT '',
    education TEXT DEFAULT '',
    languages TEXT DEFAULT '',
    approach TEXT DEFAULT '',
    interests TEXT DEFAULT '',
    services TEXT DEFAULT '',
    certificates TEXT DEFAULT '',
    gallery_image_url TEXT DEFAULT '',
    gallery_link_url TEXT DEFAULT '',
    gallery_note TEXT DEFAULT '',
    location TEXT DEFAULT '',
    address TEXT DEFAULT '',
    phone TEXT DEFAULT '',
    mobile TEXT DEFAULT '',
    appointment_url TEXT DEFAULT '',
    website_url TEXT DEFAULT '',
    instagram_url TEXT DEFAULT '',
    linkedin_url TEXT DEFAULT '',
    maps_url TEXT DEFAULT '',
    is_active BOOLEAN NOT NULL DEFAULT true,
    display_order INTEGER NOT NULL DEFAULT 0,
    created TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_psychologists_active_order
    ON public.psychologists (is_active, display_order);

ALTER TABLE IF EXISTS public.psychologists OWNER to anon;

GRANT SELECT ON public.psychologists TO anon;
GRANT ALL ON public.psychologists TO authenticated;
GRANT USAGE, SELECT ON SEQUENCE public.psychologists_id_seq TO authenticated;

DROP TRIGGER IF EXISTS trg_psychologists_updated ON public.psychologists;
CREATE TRIGGER trg_psychologists_updated
    BEFORE UPDATE ON public.psychologists
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_column();

INSERT INTO public.psychologists (
    slug, full_name, title_prefix, headline, profile_headline, sidebar_tagline,
    photo_url, card_summary, card_badges, about, education, languages, approach,
    interests, services, certificates, gallery_image_url, gallery_link_url, gallery_note,
    location, address, phone, mobile, appointment_url, website_url,
    instagram_url, linkedin_url, maps_url, is_active, display_order
) VALUES (
    $p_slug$selma-ogulturk$p_slug$,
    $p_name$Selma Oğultürk$p_name$,
    $p_title$Psk.$p_title$,
    $p_headline$Psikolog • Ankara / Online$p_headline$,
    $p_profile_headline$Psikoloji • Ankara • Online Danışmanlık$p_profile_headline$,
    $p_sidebar_tagline$Psikolog • TED Üniversitesi Mezunu$p_sidebar_tagline$,
    $p_photo$assets/images/psychologists/selma-ogulturk.jpg$p_photo$,
    $p_card_summary$TED Üniversitesi Psikoloji (İngilizce) mezunu. Çocuk, ergen ve yetişkinlerle bilimsel temelli ve yapılandırılmış terapi süreçleri yürütmektedir.$p_card_summary$,
    $p_card_badges$Bilişsel Davranışçı Terapi
Şema Terapi$p_card_badges$,
    $p_about$<p class="text-muted" style="line-height:1.9;">TED Üniversitesi Psikoloji (İngilizce) mezunu bir psikolog olarak; çocuk, ergen ve yetişkinlerle çalışmakta, danışanlarıma bilimsel temelli ve yapılandırılmış bir terapi süreci sunmaktayım. Terapi yaklaşımımın temelini Bilişsel Davranışçı Terapi (BDT) ve Şema Terapi oluşturmaktadır. Çalışmalarımda, yalnızca mevcut belirtileri azaltmayı değil; kişinin düşünce, duygu ve davranış örüntülerini derinlemesine anlayarak kalıcı ve sürdürülebilir değişim sağlamayı hedeflerim.</p>
<p class="text-muted" style="line-height:1.9;">Mesleki pratiğim boyunca bireysel psikoterapi süreçlerinin yanı sıra psikolojik değerlendirme, test uygulamaları ve profesyonel raporlama alanlarında aktif görev aldım. Kurumsal projeler kapsamında yürüttüğüm değerlendirme süreçleri, analitik bakış açımı ve klinik gözlem yetkinliğimi güçlendirmiştir. Ayrıca, MMPI temelli ve tarafımdan geliştirilen özgün ölçme-değerlendirme sistemi sayesinde danışanlarımı objektif, sistematik ve bütüncül bir çerçevede ele alarak kişiye özel müdahale planları oluşturmaktayım.</p>
<p class="text-muted" style="line-height:1.9;">Terapi sürecini; gizlilik, etik ilkelere bağlılık ve profesyonellik çerçevesinde yürütürüm. Danışanlarımın kendilerini yargılanmadan ifade edebilecekleri güvenli bir alan oluşturmayı öncelik kabul ederim. Çünkü psikolojik iyileşme, kişinin kendini gerçekten anlaşılmış ve güvende hissettiği noktada başlar.</p>
<p class="text-muted" style="line-height:1.9;">Günlük yaşamda zorlanma, kaygı, stres, duygusal yükler, karar verme süreçleri, öz güven problemleri, ilişki dinamikleri veya kendinizi daha iyi tanıma ihtiyacı gibi farklı konularda destek arıyorsanız; terapi sürecini birlikte, güvenli ve profesyonel bir çerçevede ele alabiliriz. Amaç, yalnızca sorunları konuşmak değil; daha dengeli, farkındalığı yüksek ve psikolojik olarak güçlü bir yaşam oluşturmaktır.</p>$p_about$,
    $p_education$Psikoloji (İngilizce), TED Üniversitesi
İşletme (İngilizce), Yandal Programı, TED Üniversitesi$p_education$,
    $p_languages$Türkçe
İngilizce$p_languages$,
    $p_approach$BDT
Şema Terapi
Projektif Testler$p_approach$,
    $p_interests$Anksiyete / Kaygı Bozuklukları
Depresyon
Panik Atak
Obsesif-Kompulsif Bozukluk
Yaygın Anksiyete Bozukluğu
Sosyal Fobi
Agorafobi
Özgül Fobi
Fobiler
Travma
Travma Sonrası Stres Bozukluğu
Yas (Matem)
Boşanma Travması
Şiddet ve İstismar
Kişilik Bozuklukları
Narsistik Kişilik Bozukluğu
Kişilerarası İlişkilerde Bozukluklar
İlişki Problemleri
Bağlanma Problemleri
Özgüven Sorunu
Dikkat Eksikliği ve Hiperaktivite
Dikkat Dağınıklığı
Öğrenme Güçlüğü
Sınav Kaygısı
Performans Kaygısı
Okul Başarısızlığı
Okula Uyum Sorunları
Aile İçi İletişim Sorunları
Kardeş Kıskançlığı
Ergenlik Bunalımı
Akran Zorbalığı
Çocuk ve Ergen Psikolojisi Problemleri
Çocuklarda Yeme Problemleri
Çocuklarda Uyku Problemleri
Çocuklarda Öfke Problemi
Ağlama ve Öfke Nöbetleri
Tırnak Yeme
Gelişim Bozuklukları
Yeme Bozuklukları
Anoreksiya
Obezite
Kilo Problemi
Lohusalık Sendromu
Uyku Bozuklukları
Somatizasyon Bozukluğu
Hipokondriazis
Vücut (Beden) Disformik Bozukluğu
Baş Dönmeleri
Unutkanlık
Motivasyon Eksikliği
Kronik Mutsuzluk
Kronik Erteleme Davranışı
Tükenmişlik Sendromu
Mobbing
İş ve Çalışan Psikolojik Problemleri
Sosyal Uyum Problemleri
Çekingenlik
Öfke
Saldırganlık
İnatlaşma
Kıskançlık
Evlenme Korkusu
Kendine Zarar Verme
Madde Kullanımıyla İlişkili Bozukluklar
İlaç Bağımlılığı
Alkol Bağımlılığı
Sigara Bağımlılığı
Oyun Bağımlılığı
İnternet Bağımlılığı
Telefon Bağımlılığı
Sosyal Medya Bağımlılığı
Alışveriş Bağımlılığı
Psikotik Bozukluklar
Distimik Bozukluk (Kronik Depresyon)
Majör Depresif Bozukluk
Uyum Bozuklukları
Davranış Bozuklukları
Yaşlılık Depresyonu
Saç ve Kıl Koparma Hastalığı (Trikotillomani)$p_interests$,
    $p_services$Bilişsel Davranışçı Terapi (BDT)
Şema Terapi
Bireysel Terapi / Danışmanlık
Çocuk ve Ergen Terapisi
Aile Terapisi ve Danışmanlığı
Evlilik Terapisi / Danışmanlığı
Evlilik Öncesi Danışmanlık
İlişki Terapisi
Online Terapi / Online Danışmanlık
Ön Görüşme
Sistemik Psikoterapi
Psikoterapi
Yetişkin Terapisi
Oyun Terapisi (Bilişsel Davranışçı Oyun Terapisi)
Masal Terapi
Sanat Terapisi
Yas Terapisi
Travma Terapisi
Şefkat Odaklı Terapi
Çözüm Odaklı Terapi
Somatik Deneyimleme
Nefes Terapisi
Progresif Kas Gevşeme Tekniği
Stres Yönetimi
Psikolojik Esneklik
Psikolojik Sağlamlık Programı
Çocuk ve Ergenler İçin Psikolojik Sağlamlık Programı
Kişisel Gelişim Danışmanlığı
Kurumsal Psikolojik Danışmanlık / Kurumsal Danışmanlık
Spor ve Egzersiz Psikolojisi
Öğrenci Koçluğu
Anne-Baba Eğitimi ve Danışmanlığı
Konuşma Terapisi
Bağımlılık Terapisi / Danışmanlığı
Sigarayı Bırakmak / Sigara Bırakma
Fobilerden Kurtulmak
Hastalık Hastalığı (Hipokondriyazis) Tedavisi
Psikoloji Randevusu / Randevu
MMPI - Minnesota Çok Yönlü Kişilik Envanteri
SCL90-R Psikolojik Belirti Tarama Testi
Beck Anksiyete Ölçeği Değerlendirme
Beck Depresyon Ölçeği
Süreklilik Anksiyete Ölçeği
Yale-Brown Obsesyon Kompulsiyon Derecelendirme Ölçeği
WISC-4 / WISC-IV Zeka Testi
Good Enough - Harris Bir İnsan Çiz Testi
Good Enough Zeka Testi
Rorschach Testi
Tematik Algı Testi (TAT)
Çocuklarda Tematik Algı Testi (CAT)
Beier Cümle Tamamlama Testi
Projektif Testler
Burdon Dikkat Testi
Frankfurter Dikkat Testi
D2 Dikkat Testi
ADHD (Dikkat Eksikliği - Hiperaktivite Bozukluğu) Testi
Denver II Gelişimsel Tarama Envanteri / Denver Gelişim Tarama Testi
AGTE - Ankara Gelişim Tarama Envanteri
Çocuk Gelişim Testi
Metropolitan Okul Olgunluğu Testi
Peabody Resim (Kelime Eşleştirme Testi)
Bender Gestalt Motor Algı Testi
Benton Görsel Bellek Testi
Gessell Gelişim Testi
Louisa Duss
Frostig Görsel Algı Testi$p_services$,
    $p_certificates$https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/30c68776/30c68776-8d7f-47ab-90d6-d20a1c51b1b8_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/48dc997c/48dc997c-7143-4323-a32a-9fbe37a8369b_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/cca1328f/cca1328f-2d60-432f-b3f2-3003357b77f8_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/6a0e6605/6a0e6605-b4c8-4e28-bbd6-94835b1eea14_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/69972ab5/69972ab5-1cd1-4a06-9326-6fb35d12b10a_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/07b72681/07b72681-4de3-4eb7-87ba-1e677e2ddf37_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/c98fffdd/c98fffdd-f1b7-4e9a-9e35-4e9e95e7ca6a_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/391ff6c6/391ff6c6-274e-4bc3-8ce4-7b0f46accf59_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/0f2ddac6/0f2ddac6-8f1e-4056-8110-252b09a4eeea_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/3a02c2ad/3a02c2ad-97da-41cb-857f-1e697e6abf4b_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/6316385d/6316385d-2871-43a0-a842-8f5c463aaff5_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/1594beb5/1594beb5-b9f6-4520-98d1-0fae4e44e3ff_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/51106ffd/51106ffd-3bdd-4ab4-8746-0aed19e68f68_large.jpg
https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/certificate/3373fa70/3373fa70-1a78-4ee5-bc97-ad251fa65460_large.jpg$p_certificates$,
    $p_gallery_image$assets/images/psychologists/selma-ogulturk-office.jpg$p_gallery_image$,
    $p_gallery_link$https://pixel-p2.s3.eu-central-1.amazonaws.com/doctor/photos/48433c6a/48433c6a-8574-44c0-91dc-d3f7afa3c074_large.jpg$p_gallery_link$,
    $p_gallery_note$Son güncelleme: 23.06.2026 • Kaynak: uzmanpsikologselmaogulturk.com$p_gallery_note$,
    $p_location$Çam Hotel, 06000 Ankara$p_location$,
    $p_address$Çam Hotel, 06000 Ankara, Türkiye$p_address$,
    $p_phone$+90 850 333 03 88$p_phone$,
    $p_mobile$+90 544 984 04 84$p_mobile$,
    $p_appointment$https://www.doktortakvimi.com/selma-ogulturk/psikoloji/ankara$p_appointment$,
    $p_website$https://www.uzmanpsikologselmaogulturk.com/$p_website$,
    $p_instagram$https://www.instagram.com/psikologselmaogulturk/$p_instagram$,
    $p_linkedin$https://www.linkedin.com/in/selma-oğultürk/$p_linkedin$,
    $p_maps$https://www.google.com/maps?q=39.9333649,32.8597412$p_maps$,
    true,
    0
)
ON CONFLICT (slug) DO NOTHING;

-- Corporate content on the psychologist list page (editable from Sayfa Yönetimi).
-- The live dump has a default on page_content.id but the fresh-install schema
-- does not, so make it explicit and idempotent before inserting.
CREATE SEQUENCE IF NOT EXISTS public.page_content_id_seq;
ALTER SEQUENCE public.page_content_id_seq OWNER TO anon;
ALTER SEQUENCE public.page_content_id_seq OWNED BY public.page_content.id;
GRANT USAGE, SELECT ON SEQUENCE public.page_content_id_seq TO anon;
GRANT USAGE, SELECT ON SEQUENCE public.page_content_id_seq TO authenticated;
ALTER TABLE public.page_content
    ALTER COLUMN id SET DEFAULT nextval('public.page_content_id_seq'::regclass);

-- Align the sequence with the explicit ids seeded by 04_data.sql before
-- inserting, otherwise the new row can collide with an existing primary key.
SELECT setval('public.page_content_id_seq',
    GREATEST(
        (SELECT COALESCE(MAX(id), 0) FROM public.page_content),
        (SELECT last_value FROM public.page_content_id_seq)
    ));

INSERT INTO public.page_content (page_key, page_title, page_subtitle, page_body) VALUES (
    'psikologlarimiz',
    'Psikologlarımız',
    'Kurumsal hizmet anlayışımız ve uzman ekibimiz',
    $p_corp$<div class="row align-items-center g-4 mb-5">
                <div class="col-lg-7">
                    <span class="badge mb-3"
                        style="background:#eef0ff;color:#667eea;font-size:0.9rem;padding:8px 14px;">Kurumsal
                        Bilgi</span>
                    <h2 class="section-title">OGULTURK A.Ş. Hakkında</h2>
                    <p class="text-muted" style="font-size:1.05rem; line-height:1.85;">
                        OGULTURK A.Ş., bireylerin kişisel ve toplumsal uyumlarını bilimsel ve objektif yöntemlerle
                        değerlendirmeyi amaçlayan bir psikolojik hizmet kuruluşudur. Merkezinde MMPI-2 (Minnesota
                        Çok Yönlü Kişilik Envanteri) bulunan değerlendirme yaklaşımımız; güvenilir ölçme araçları,
                        etik ilkelere bağlılık ve gizlilik esasları üzerine kuruludur.
                    </p>
                    <p class="text-muted" style="font-size:1.05rem; line-height:1.85;">
                        Amacımız, danışanlarımıza yalnızca bir test sonucu sunmak değil; kendilerini daha iyi
                        tanımalarına, güçlü yönlerini fark etmelerine ve ihtiyaç duydukları alanlarda profesyonel
                        destek almalarına yardımcı olmaktır. Tüm süreçlerimiz KVKK kapsamında, kişisel verilerin
                        korunması ilkesiyle yürütülür.
                    </p>
                </div>
                <div class="col-lg-5">
                    <div class="corp-highlight">
                        <div class="row g-2">
                            <div class="col-6">
                                <div class="corp-stat">
                                    <span class="num"><i class="fas fa-flask"></i></span>
                                    <span class="lbl">Bilimsel Temelli Yaklaşım</span>
                                </div>
                            </div>
                            <div class="col-6">
                                <div class="corp-stat">
                                    <span class="num"><i class="fas fa-user-shield"></i></span>
                                    <span class="lbl">Gizlilik ve Etik İlke</span>
                                </div>
                            </div>
                            <div class="col-6">
                                <div class="corp-stat">
                                    <span class="num"><i class="fas fa-clipboard-check"></i></span>
                                    <span class="lbl">Objektif Değerlendirme</span>
                                </div>
                            </div>
                            <div class="col-6">
                                <div class="corp-stat">
                                    <span class="num"><i class="fas fa-hand-holding-heart"></i></span>
                                    <span class="lbl">Danışan Odaklı Hizmet</span>
                                </div>
                            </div>
                        </div>
                    </div>
                </div>
            </div>

            <div class="row g-4 mb-5">
                <div class="col-md-4">
                    <div class="about-card">
                        <div class="about-icon"><i class="fas fa-bullseye"></i></div>
                        <h5 class="fw-bold mb-3">Hizmet Anlayışımız</h5>
                        <p class="text-muted mb-0">Her danışanı kendi yaşam öyküsü, ihtiyaçları ve hedefleri içinde ele
                            alır; bilimsel temelli, yapılandırılmış ve kişiye özel bir değerlendirme süreci sunarız.</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="about-card">
                        <div class="about-icon"><i class="fas fa-shield-alt"></i></div>
                        <h5 class="fw-bold mb-3">Güven ve Gizlilik</h5>
                        <p class="text-muted mb-0">Tüm değerlendirme ve görüşme süreçleri gizlilik ilkesiyle yürütülür.
                            Kişisel veriler KVKK'ya uygun şekilde korunur ve yetkisiz kişilerle paylaşılmaz.</p>
                    </div>
                </div>
                <div class="col-md-4">
                    <div class="about-card">
                        <div class="about-icon"><i class="fas fa-users"></i></div>
                        <h5 class="fw-bold mb-3">Profesyonel Kadro</h5>
                        <p class="text-muted mb-0">Alanında eğitimli, etik değerlere bağlı ve sürekli gelişimi önemseyen
                            uzman psikologlarımızla hizmet veriyoruz.</p>
                    </div>
                </div>
            </div>$p_corp$
)
ON CONFLICT (page_key) DO NOTHING;

-- Admin page permission
INSERT INTO public.page_permissions (page_name, page_title, admin, psychologist)
VALUES ('settings-psychologists', 'Psikolog Profili', true, true)
ON CONFLICT (page_name) DO NOTHING;
