// Kişisel Bilgi Formu JavaScript

$(document).ready(function() {
    const $form = $('#personalInfoForm');
    const $tcNoInput = $('#tcNo');
    
    // Referans verilerini yükle
    loadReferenceData();
    
    // Test için alanları doldur
    fillTestData();
    
    // TC Kimlik No sadece rakam girişi
    $tcNoInput.on('input', function() {
        $(this).val($(this).val().replace(/[^0-9]/g, ''));
    });
    
    // Kurum seçildiğinde kod ve adı otomatik doldur
    $('#institution').on('change', function() {
        const selected = $(this).find(':selected');
        const code = selected.data('code') || '';
        const name = selected.data('name') || '';
        $('#institutionCode').val(code);
        $('#institutionName').val(name);
    });
    
    // Form gönderimi
    $form.on('submit', async function(e) {
        e.preventDefault();
        
        // Önceki hata mesajlarını temizle
        hideError();
        
        // Form verilerini topla
        const formData = {
            firstName: $('#firstName').val(),
            lastName: $('#lastName').val(),
            tcNo: $('#tcNo').val(),
            email: $('#email').val().trim(),
            gender: $('#gender').val(),
            age: parseInt($('#age').val()),
            institutionCode: $('#institutionCode').val(),
            institutionName: $('#institutionName').val(),
            profession: $('#profession').val(),
            education: $('#education').val(),
            maritalStatus: $('#maritalStatus').val(),
        };
        
        // TC Kimlik No kontrolü
        if (formData.tcNo.length !== 11) {
            alert('TC Kimlik No 11 haneli olmalıdır.');
            return;
        }

        // Email validation
        if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(formData.email)) {
            alert('Geçerli bir e-posta adresi giriniz.');
            return;
        }
        
        // Yaş kontrolü (MMPI için 16 yaş ve üzeri)
        if (formData.age < 16) {
            alert('MMPI testi 16 yaş ve üzeri bireyler için uygundur.');
            return;
        }
        
        // Önceki test kontrolü yap
        const hasCompletedTest = await checkPreviousTestForPersonalInfo(formData);
        if (hasCompletedTest) {
            return; // Test durduruldu
        }

        // Yeni bir test başlatılıyor: önceki katılımcıya ait kaydedilmiş
        // ilerlemeyi, oturum kodunu ve test sonuçlarını temizle. Sunucu aynı
        // TC için devam eden testi varsa participant_start onu döndürür.
        if (window.MMPIStorage) {
            MMPIStorage.clearSurveySession();
        }

        // Verileri localStorage'a kaydet
        localStorage.setItem('mmpiPersonalInfo', JSON.stringify(formData));
        
        // Sunucuda katılımcı oturumunu başlat (participant_start RPC)
        saveParticipantToPostgreSQL(formData).then(() => {
            // KVKK onay sayfasına yönlendir
            window.location.href = 'kvkk-consent.html';
        }).catch(error => {
            console.error('Katılımcı bilgileri kaydedilemedi:', error);
            
            // Kullanıcıya hata mesajı göster
            const errorMessage = error.message || 'Veritabanı bağlantısında sorun yaşanıyor.';
            showError(errorMessage);
            
            // Hata durumunda yönlendirme yapma
            return;
        });
    });
});

// Varsayılan referans verileri (API bağlantısı kurulamazsa kullanılır)
const FALLBACK_DATA = {
    genders: [
        { name: 'Erkek', code: 'erkek' },
        { name: 'Kadın', code: 'kadin' },
        { name: 'Diğer', code: 'other' }
    ],
    professions: [
        { name: 'Öğrenci' }, { name: 'Öğretmen' }, { name: 'Doktor' },
        { name: 'Hemşire' }, { name: 'Mühendis' }, { name: 'Avukat' },
        { name: 'Mimar' }, { name: 'İşletmeci' }, { name: 'Memur' },
        { name: 'İşçi' }, { name: 'Emekli' }, { name: 'Ev Hanımı' },
        { name: 'Serbest Meslek' }, { name: 'Güvenlik Görevlisi' },
        { name: 'Teknisyen' }, { name: 'Esnaf' }, { name: 'Çiftçi' },
        { name: 'Diğer' }
    ],
    educationLevels: [
        { name: 'İlkokul' }, { name: 'Ortaokul' }, { name: 'Lise' },
        { name: 'Ön Lisans' }, { name: 'Lisans' }, { name: 'Yüksek Lisans' },
        { name: 'Doktora' }, { name: 'Profesörlük' }
    ],
    maritalStatuses: [
        { name: 'Bekar' }, { name: 'Evli' }, { name: 'Boşanmış' }, { name: 'Dul' }
    ],
    institutions: [
        { institution_code: 'KUR001', institution_name: 'İstanbul Üniversitesi' },
        { institution_code: 'KUR002', institution_name: 'Ankara Üniversitesi' },
        { institution_code: 'KUR003', institution_name: 'Ege Üniversitesi' },
        { institution_code: 'KUR004', institution_name: 'Bilkent Üniversitesi' },
        { institution_code: 'KUR005', institution_name: 'ODTÜ' }
    ]
};

// Referans verilerini API'den yükle ve dropdown'ları doldur
async function loadReferenceData() {
    // Önce varsayılan verileri yükle (API başarısız olursa bile form çalışsın)
    populateFallbackData();

    if (typeof PG_API === 'undefined' || !PG_API) {
        console.log('PG_API bağlantısı mevcut değil, varsayılan veriler kullanılıyor.');
        return;
    }
    
    try {
        // Cinsiyetleri yükle
        const { data: genders, error: genderErr } = await PG_API
            .from('genders')
            .select('name, code')
            .order('sort_order', { ascending: true });
        if (!genderErr && genders && genders.length > 0) {
            const $gender = $('#gender');
            const selectedGender = $gender.val();
            $gender.find('option:not(:first)').remove();
            genders.forEach(g => {
                $gender.append(`<option value="${escapeHtml(g.code)}">${escapeHtml(g.name)}</option>`);
            });
            if (selectedGender) $gender.val(selectedGender);
        }
        
        // Meslekleri yükle
        const { data: professions, error: profErr } = await PG_API
            .from('professions')
            .select('name')
            .order('sort_order', { ascending: true });
        if (!profErr && professions && professions.length > 0) {
            const $profession = $('#profession');
            const selectedProfession = $profession.val();
            $profession.find('option:not(:first)').remove();
            professions.forEach(p => {
                $profession.append(`<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`);
            });
            if (selectedProfession) $profession.val(selectedProfession);
        }
        
        // Eğitim seviyelerini yükle
        const { data: educationLevels, error: eduErr } = await PG_API
            .from('education_levels')
            .select('name')
            .order('sort_order', { ascending: true });
        if (!eduErr && educationLevels && educationLevels.length > 0) {
            const $education = $('#education');
            const selectedEducation = $education.val();
            $education.find('option:not(:first)').remove();
            educationLevels.forEach(e => {
                $education.append(`<option value="${escapeHtml(e.name)}">${escapeHtml(e.name)}</option>`);
            });
            if (selectedEducation) $education.val(selectedEducation);
        }
        
        // Medeni durumları yükle
        const { data: maritalStatuses, error: marErr } = await PG_API
            .from('marital_statuses')
            .select('name')
            .order('sort_order', { ascending: true });
        if (!marErr && maritalStatuses && maritalStatuses.length > 0) {
            const $marital = $('#maritalStatus');
            const selectedMarital = $marital.val();
            $marital.find('option:not(:first)').remove();
            maritalStatuses.forEach(m => {
                $marital.append(`<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`);
            });
            if (selectedMarital) $marital.val(selectedMarital);
        }
        
        // Kurumları yükle
        const { data: institutions, error: instErr } = await PG_API
            .from('institutions')
            .select('institution_code, institution_name')
            .order('sort_order', { ascending: true });
        if (!instErr && institutions && institutions.length > 0) {
            const $institution = $('#institution');
            const selectedInstitution = $institution.val();
            $institution.find('option:not(:first)').remove();
            institutions.forEach(i => {
                $institution.append(
                    `<option value="${escapeHtml(i.institution_code)}" data-code="${escapeHtml(i.institution_code)}" data-name="${escapeHtml(i.institution_name)}">${escapeHtml(i.institution_code)} - ${escapeHtml(i.institution_name)}</option>`
                );
            });
            if (selectedInstitution) $institution.val(selectedInstitution).trigger('change');
        }
        
    } catch (error) {
        console.error('Referans verileri yüklenirken hata, varsayılan veriler kullanılıyor:', error);
    }
}

// Varsayılan verileri dropdown'lara yükle
function populateFallbackData() {
    const $gender = $('#gender');
    FALLBACK_DATA.genders.forEach(g => {
        $gender.append(`<option value="${escapeHtml(g.code)}">${escapeHtml(g.name)}</option>`);
    });

    const $profession = $('#profession');
    FALLBACK_DATA.professions.forEach(p => {
        $profession.append(`<option value="${escapeHtml(p.name)}">${escapeHtml(p.name)}</option>`);
    });

    const $education = $('#education');
    FALLBACK_DATA.educationLevels.forEach(e => {
        $education.append(`<option value="${escapeHtml(e.name)}">${escapeHtml(e.name)}</option>`);
    });

    const $marital = $('#maritalStatus');
    FALLBACK_DATA.maritalStatuses.forEach(m => {
        $marital.append(`<option value="${escapeHtml(m.name)}">${escapeHtml(m.name)}</option>`);
    });

    const $institution = $('#institution');
    FALLBACK_DATA.institutions.forEach(i => {
        $institution.append(
            `<option value="${escapeHtml(i.institution_code)}" data-code="${escapeHtml(i.institution_code)}" data-name="${escapeHtml(i.institution_name)}">${escapeHtml(i.institution_code)} - ${escapeHtml(i.institution_name)}</option>`
        );
    });
}

// Katılımcı bilgilerini kaydet ve sunucu oturumu (test + token) oluştur
async function saveParticipantToPostgreSQL(participantData) {
    if (typeof PG_API === 'undefined' || !PG_API) {
        throw new Error('Veritabanı bağlantısı kurulamadı');
    }

    try {
        // Sunucu, aynı TC için tamamlanmış test varsa reddeder; devam eden
        // testi yeniden kullanır ve imzalı katılımcı tokenı döndürür.
        const { data, error } = await PG_API.rpc('participant_start', { p_data: participantData });
        if (error) throw error;

        const participant = data && data.participant;
        const testResult = data && data.test_result;
        const token = data && data.token;
        if (!participant || !testResult || !token) {
            throw new Error('Katılımcı oturumu oluşturulamadı');
        }

        localStorage.setItem('mmpiParticipantId', participant.id);
        localStorage.setItem('mmpiParticipantToken', token);
        localStorage.setItem('mmpiSessionCode', testResult.session_code || '');
        localStorage.setItem('mmpiTestStartTime', testResult.start_time || new Date().toISOString());
        localStorage.setItem('mmpiTestProgress', JSON.stringify({
            currentQuestionIndex: testResult.current_index || 0,
            answers: testResult.test_answers || {},
            dontKnowCount: testResult.dont_know_count || 0,
            startTime: testResult.start_time || new Date().toISOString(),
            lastSaved: new Date().toISOString(),
            tcNo: participantData.tcNo,
            participantId: participant.id
        }));

        return data;
    } catch (error) {
        console.error('Katılımcı oturumu başlatma hatası:', error);
        const msg = error && error.message ? error.message : String(error || '');
        if (/failed to fetch|networkerror/i.test(msg)) {
            throw new Error('İnternet bağlantısı sorunu nedeniyle veritabanına erişilemiyor');
        }
        throw new Error('Katılımcı kaydı yapılamadı: ' + msg);
    }
}

// TC Kimlik No doğrulama fonksiyonu (opsiyonel)
function validateTCNo(tcNo) {
    if (tcNo.length !== 11) return false;
    
    const digits = tcNo.split('').map(Number);
    
    // İlk hane 0 olamaz
    if (digits[0] === 0) return false;
    
    // 10. hane kontrolü
    const sum1 = (digits[0] + digits[2] + digits[4] + digits[6] + digits[8]) * 7;
    const sum2 = digits[1] + digits[3] + digits[5] + digits[7];
    const check1 = (sum1 - sum2) % 10;
    
    if (check1 !== digits[9]) return false;
    
    // 11. hane kontrolü
    const sum3 = digits.slice(0, 10).reduce((a, b) => a + b, 0);
    const check2 = sum3 % 10;
    
    if (check2 !== digits[10]) return false;
    
    return true;
}

// Kişisel bilgi sayfasında önceki test kontrolü (sunucu RPC)
async function checkPreviousTestForPersonalInfo(formData) {
    try {
        if (!formData.tcNo || formData.tcNo.length !== 11) return false;
        if (typeof PG_API === 'undefined' || !PG_API) return false;

        const { data, error } = await PG_API.rpc('participant_precheck', { p_tc_no: formData.tcNo });
        if (error) {
            console.error('Önceki test kontrolü başarısız:', error);
            return false;
        }
        if (data && data.completed) {
            showPreviousTestWarningForPersonalInfo({
                created: data.completed_at,
                status: data.status
            });
            return true;
        }
        return false;
    } catch (error) {
        console.error('Önceki test kontrolü hatası:', error);
        return false;
    }
}

// Kişisel bilgi sayfasında önceki test uyarısı göster
function showPreviousTestWarningForPersonalInfo(previousTest) {
    const createdValue = previousTest && previousTest.created;
    const testDate = createdValue && !isNaN(new Date(createdValue).getTime())
        ? new Date(createdValue).toLocaleDateString('tr-TR')
        : '';
    
    // Mevcut form container'ını bul ve içeriğini değiştir
    const formContainer = document.querySelector('.card');
    if (formContainer) {
        formContainer.innerHTML = `
            <div class="text-center">
                <div class="mb-4">
                    <i class="fas fa-exclamation-triangle text-warning" style="font-size: 4rem;"></i>
                </div>
                <h3 class="text-warning mb-4">Test Daha Önce Tamamlanmış</h3>
                <div class="alert alert-warning">
                    <p class="mb-2"><strong>Bu kişisel bilgilerle daha önce test yapılmış ve tamamlanmış${testDate ? ' (' + testDate + ')' : ''}.</strong></p>
                    <p class="mb-0">Aynı kişi için tekrar test yapılamaz.</p>
                </div>
                <div class="mt-4">
                    <button class="btn btn-primary btn-lg" onclick="window.location.href='index.html'">
                        <i class="fas fa-home"></i> Ana Sayfaya Dön
                    </button>
                </div>
            </div>
        `;
    }
}

// Test için örnek verileri doldur
function fillTestData() {
    // Sadece localhost'ta ve alanlar boşsa test verileri doldur
    if (window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1') {
        if (!$('#firstName').val()) $('#firstName').val('Test');
        if (!$('#lastName').val()) $('#lastName').val('Kullanıcı');
        if (!$('#tcNo').val()) $('#tcNo').val('12345678921');
        if (!$('#email').val()) $('#email').val('test@example.com');
        if (!$('#age').val()) $('#age').val('16');
        
        // Referans verileri yüklendikten sonra dropdown değerlerini ayarla
        setTimeout(() => {
            if (!$('#gender').val()) $('#gender').val('erkek');
            if (!$('#profession').val()) $('#profession').val('Öğrenci');
            if (!$('#education').val()) $('#education').val('Lise');
            if (!$('#maritalStatus').val()) $('#maritalStatus').val('Bekar');
            if (!$('#institution').val()) {
                const $inst = $('#institution');
                if ($inst.find('option[value="KUR001"]').length) {
                    $inst.val('KUR001').trigger('change');
                }
            }
        }, 500);
    }
    // Canlı ortamda alanlar boş kalacak
}

// Hata mesajı göster
function showError(message) {
    const $errorDiv = $('#errorMessage');
    const $errorText = $('#errorText');
    
    if ($errorDiv.length && $errorText.length) {
        $errorText.text(message);
        $errorDiv.css('display', 'block');
        
        // Sayfanın en üstüne scroll yap
        $('html, body').animate({ scrollTop: 0 }, 300);
    }
}

// Hata mesajını gizle
function hideError() {
    const $errorDiv = $('#errorMessage');
    if ($errorDiv.length) {
        $errorDiv.css('display', 'none');
    }
}