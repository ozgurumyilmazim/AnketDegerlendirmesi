// ====================================================================
// MailTemplates — shared letter templates stored in the settings table.
// Falls back to localStorage/defaults when the database is unavailable.
// ====================================================================
(function () {
    const STORAGE_PREFIX = 'mmpi_letter_';
    const SETTING_PREFIX = 'letter_template_';

    const defaults = {
        invite: {
            title: '<i class="fas fa-paper-plane me-2"></i>Davet Mektubu Şablonu',
            badge: 'Kişisel davet',
            subject: 'MMPI-2 Psikolojik Değerlendirme Daveti',
            body: `Sayın {{AD_SOYAD}},

Kurumumuzun psikolojik değerlendirme sürecinin bir parçası olarak MMPI-2 testini tamamlamanız gerekmektedir.

Test Bilgileri:
• Tarih      : {{TEST_TARIHI}}
• Erişim     : {{SINAV_LINKI}}
• Süre       : Yaklaşık 90 dakika

Teste başlamadan önce kimlik doğrulaması için TC Kimlik Numaranız ({{TCKN}}) gerekecektir.

Test sırasında herhangi bir sorunla karşılaşırsanız lütfen aşağıdaki bilgilerden bize ulaşın:
{{ILETISIM_BILGISI}}

Saygılarımızla,
{{PSIKOLOG_ADI}}
{{KURUM_ADI}}`
        },
        result: {
            title: '<i class="fas fa-clipboard-check me-2"></i>Sonuç Bildirimi Şablonu',
            badge: 'Test sonucu',
            subject: 'MMPI-2 Test Sonuçlarınız Hazır',
            body: `Sayın {{AD_SOYAD}},

{{TEST_TARIHI}} tarihinde tamamlamış olduğunuz MMPI-2 psikolojik değerlendirme testi sonuçlarınız hazırlanmıştır.

Sonuçlarınızı değerlendiren psikolog: {{PSIKOLOG_ADI}}
Sonuç tarihi: {{SONUC_TARIHI}}

Sonuçlarınız hakkında görüşmek ve detaylı bilgi almak için bizimle iletişime geçebilirsiniz:
{{ILETISIM_BILGISI}}

Değerlendirme sürecine katılımınız için teşekkür ederiz.

Saygılarımızla,
{{KURUM_ADI}}`
        },
        reminder: {
            title: '<i class="fas fa-bell me-2"></i>Hatırlatma Mektubu Şablonu',
            badge: 'Hatırlatma',
            subject: 'Hatırlatma: MMPI-2 Testinizi Henüz Tamamlamadınız',
            body: `Sayın {{AD_SOYAD}},

Size daha önce ilettiğimiz MMPI-2 psikolojik değerlendirme testini henüz tamamlamadığınızı fark ettik.

Teste erişmek için: {{SINAV_LINKI}}

Son katılım tarihi: {{TEST_TARIHI}}

Herhangi bir sorunuz veya teknik bir sorun yaşıyorsanız lütfen bizimle iletişime geçin:
{{ILETISIM_BILGISI}}

Saygılarımızla,
{{PSIKOLOG_ADI}}
{{KURUM_ADI}}`
        }
    };

    function copyTemplate(template) {
        return {
            subject: template && template.subject ? String(template.subject) : '',
            body: template && template.body ? String(template.body) : ''
        };
    }

    function parseSettingValue(value) {
        if (!value) return null;
        if (typeof value === 'object' && (value.subject !== undefined || value.body !== undefined)) {
            return copyTemplate(value);
        }
        if (typeof value === 'string') {
            try {
                const parsed = JSON.parse(value);
                if (parsed && (parsed.subject !== undefined || parsed.body !== undefined)) {
                    return copyTemplate(parsed);
                }
            } catch (_) {
                return null;
            }
        }
        return null;
    }

    function getLocal(key) {
        try {
            const raw = localStorage.getItem(STORAGE_PREFIX + key);
            return raw ? parseSettingValue(raw) : null;
        } catch (_) {
            return null;
        }
    }

    function saveLocal(key, template) {
        try {
            localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(copyTemplate(template)));
        } catch (_) {
            // Ignore storage quota/privacy errors.
        }
    }

    function escapeHtml(value) {
        return String(value ?? '')
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#039;');
    }

    function textToHtml(text) {
        return '<div style="font-family: Arial, sans-serif; font-size: 14px; line-height: 1.6;">' +
            escapeHtml(text).replace(/\n/g, '<br>') +
            '</div>';
    }

    function render(text, variables) {
        let result = String(text ?? '');
        const values = variables || {};
        Object.keys(values).forEach((key) => {
            const placeholder = '{{' + key + '}}';
            result = result.replaceAll(placeholder, String(values[key] ?? ''));
        });
        return result;
    }

    async function loadSetting(settingKey, fallback = '') {
        if (window.PG_API) {
            try {
                const { data, error } = await window.PG_API
                    .from('settings')
                    .select('setting_value')
                    .eq('setting_key', settingKey)
                    .maybeSingle();
                if (!error && data && data.setting_value !== null && data.setting_value !== undefined) {
                    return data.setting_value;
                }
            } catch (_) {
                // Fall through to fallback.
            }
        }
        return fallback;
    }

    async function load(key) {
        let template = null;

        if (window.PG_API) {
            try {
                const { data, error } = await window.PG_API
                    .from('settings')
                    .select('setting_value')
                    .eq('setting_key', SETTING_PREFIX + key)
                    .maybeSingle();
                if (!error && data && data.setting_value) {
                    template = parseSettingValue(data.setting_value);
                }
            } catch (_) {
                template = null;
            }
        }

        if (!template) template = getLocal(key);
        if (!template && defaults[key]) template = copyTemplate(defaults[key]);
        if (!template) template = { subject: '', body: '' };

        saveLocal(key, template);
        return template;
    }

    async function save(key, template) {
        const normalized = copyTemplate(template);
        saveLocal(key, normalized);

        if (window.PG_API) {
            const { error } = await window.PG_API
                .from('settings')
                .upsert([{
                    setting_key: SETTING_PREFIX + key,
                    setting_value: JSON.stringify(normalized)
                }], { onConflict: 'setting_key' });
            if (error) {
                throw new Error(typeof error === 'string' ? error : (error.message || 'Şablon kaydedilemedi.'));
            }
        }
        return normalized;
    }

    async function reset(key) {
        try {
            localStorage.removeItem(STORAGE_PREFIX + key);
        } catch (_) {
            // Ignore.
        }

        if (window.PG_API) {
            const { error } = await window.PG_API
                .from('settings')
                .eq('setting_key', SETTING_PREFIX + key)
                .delete();
            if (error) {
                throw new Error(typeof error === 'string' ? error : (error.message || 'Şablon sıfırlanamadı.'));
            }
        }
        return copyTemplate(defaults[key]);
    }

    window.MailTemplates = {
        defaults,
        load,
        save,
        reset,
        getLocal,
        saveLocal,
        render,
        escapeHtml,
        textToHtml,
        loadSetting
    };
})();
