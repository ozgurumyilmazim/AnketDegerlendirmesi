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
        // ilerlemeyi, oturum kodunu ve test sonuçlarını temizle. Böylece
        // aynı tarayıcıda yeni bilgilerle başlayan kişi tüm soruları
        // baştan cevaplar.
        if (window.MMPIStorage) {
            MMPIStorage.clearSurveySession();
        }

        // Verileri localStorage'a kaydet
        localStorage.setItem('mmpiPersonalInfo', JSON.stringify(formData));
        
        // PG_API'e katılımcı bilgilerini kaydet (eğer yapılandırılmışsa)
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
                $gender.append(`<option value="${g.code}">${g.name}</option>`);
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
                $profession.append(`<option value="${p.name}">${p.name}</option>`);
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
                $education.append(`<option value="${e.name}">${e.name}</option>`);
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
                $marital.append(`<option value="${m.name}">${m.name}</option>`);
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
                    `<option value="${i.institution_code}" data-code="${i.institution_code}" data-name="${i.institution_name}">${i.institution_code} - ${i.institution_name}</option>`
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
        $gender.append(`<option value="${g.code}">${g.name}</option>`);
    });

    const $profession = $('#profession');
    FALLBACK_DATA.professions.forEach(p => {
        $profession.append(`<option value="${p.name}">${p.name}</option>`);
    });

    const $education = $('#education');
    FALLBACK_DATA.educationLevels.forEach(e => {
        $education.append(`<option value="${e.name}">${e.name}</option>`);
    });

    const $marital = $('#maritalStatus');
    FALLBACK_DATA.maritalStatuses.forEach(m => {
        $marital.append(`<option value="${m.name}">${m.name}</option>`);
    });

    const $institution = $('#institution');
    FALLBACK_DATA.institutions.forEach(i => {
        $institution.append(
            `<option value="${i.institution_code}" data-code="${i.institution_code}" data-name="${i.institution_name}">${i.institution_code} - ${i.institution_name}</option>`
        );
    });
}

// Katılımcı bilgilerini PG_API'e kaydet
async function saveParticipantToPostgreSQL(participantData) {
    // PG_API bağlantısı kontrolü
    if (typeof PG_API === 'undefined' || !PG_API) {
        console.log('PG_API bağlantısı mevcut değil, sadece localStorage kullanılıyor.');
        throw new Error('Veritabanı bağlantısı kurulamadı');
    }
    
    try {
        // Önce aynı TC No ile kayıt var mı kontrol et
        const { data: existingParticipant, error: checkError } = await PG_API
            .from('participants')
            .select('id')
            .eq('tc_no', participantData.tcNo)
            .single();
        
        if (checkError && checkError.code !== 'PGRST116') {
            // PGRST116 = No rows found, bu normal
            throw checkError;
        }
        
        if (existingParticipant) {
            console.log('Bu TC No ile kayıt mevcut, bilgiler güncelleniyor.');
            const { data: updated, error: updateError } = await PG_API
                .from('participants')
                .eq('id', existingParticipant.id)
                .update({
                    first_name: participantData.firstName,
                    last_name: participantData.lastName,
                    gender: participantData.gender,
                    age: participantData.age,
                    institution_code: participantData.institutionCode,
                    profession: participantData.profession,
                    education: participantData.education,
                    marital_status: participantData.maritalStatus,
                    email: participantData.email
                })
                .select();

            if (updateError) {
                throw updateError;
            }

            localStorage.setItem('mmpiParticipantId', existingParticipant.id);
            return updated;
        }
        
        console.log('Gender değeri:', participantData.gender);
        
        // Yeni katılımcı kaydet
        // gender değeri artık doğrudan veritabanındaki code değeridir (erkek/kadin/other)
        const { data, error } = await PG_API
            .from('participants')
            .insert([{
                first_name: participantData.firstName,
                last_name: participantData.lastName,
                tc_no: participantData.tcNo,
                email: participantData.email,
                gender: participantData.gender,
                age: participantData.age,
                institution_code: participantData.institutionCode,
                profession: participantData.profession,
                education: participantData.education,
                marital_status: participantData.maritalStatus
            }])
            .select();
        
        if (error) {
            throw error;
        }
        
        console.log('Katılımcı bilgileri PG_API\'e kaydedildi:', data);
        
        // Katılımcı ID'sini localStorage'a kaydet
        if (data && data.length > 0) {
            localStorage.setItem('mmpiParticipantId', data[0].id);
        }
        
        return data;
        
    } catch (error) {
        console.error('PG_API katılımcı kayıt hatası:', error);
        
        // Bağlantı hatası mesajını daha açıklayıcı hale getir
        if (error.message.includes('Failed to fetch') || error.message.includes('NetworkError')) {
            throw new Error('İnternet bağlantısı sorunu nedeniyle veritabanına erişilemiyor');
        } else if (error.message.includes('Invalid API key') || error.message.includes('Unauthorized')) {
            throw new Error('Veritabanı yetkilendirme hatası');
        } else {
            throw new Error('Veritabanı kayıt hatası: ' + error.message);
        }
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

// Kişisel bilgi sayfasında önceki test kontrolü
async function checkPreviousTestForPersonalInfo(formData) {
    try {
        console.log('checkPreviousTestForPersonalInfo başladı');
        
        // Normalize edilmiş katılımcı bilgileri
        const normalizedInfo = {
            name: formData.firstName,
            surname: formData.lastName,
            tcNo: formData.tcNo // TC No'yu benzersiz kimlik olarak kullan
        };
        
        if (!normalizedInfo.name || !normalizedInfo.surname || !normalizedInfo.tcNo) {
            console.log('Katılımcı bilgileri eksik, test devam edebilir');
            return false;
        }
        
        // PG_API bağlantısı kontrolü
        if (typeof PG_API === 'undefined' || !PG_API) {
            console.log('PG_API bağlantısı mevcut değil, test devam edebilir');
            return false;
        }
        
        try {
            // TC No üzerinden katılımcıyı bul
            const { data: participantData, error: participantError } = await PG_API
                .from('participants')
                .select('id')
                .eq('tc_no', normalizedInfo.tcNo)
                .limit(1);
            
            if (participantError) {
                console.error('Katılımcı kontrolü başarısız:', participantError);
                return false;
            }
            
            if (participantData && participantData.length > 0) {
                // Bu katılımcının tamamlanmış testi var mı kontrol et
                const { data, error } = await PG_API
                    .from('test_results')
                    .select('id, created, status')
                    .eq('participant_id', participantData[0].id)
                    .eq('status', 'completed')
                    .order('created', { ascending: false })
                    .limit(1);
                
                if (error) {
                    console.error('Test sonuçları kontrolü başarısız:', error);
                    return false;
                }
                
                if (data && data.length > 0) {
                    console.log('PG_API\'de aynı kişinin testi bulundu:', data[0]);
                    showPreviousTestWarningForPersonalInfo(data[0]);
                    return true;
                }
            }
        } catch (PostgreSQLError) {
            console.error('PG_API bağlantı hatası:', PostgreSQLError);
            return false;
        }
        
        console.log('Önceki test bulunamadı, test başlayabilir');
        return false;
        
    } catch (error) {
        console.error('Önceki test kontrolü hatası:', error);
        // Hata durumunda teste devam et
        return false;
    }
}

// Kişisel bilgi sayfasında önceki test uyarısı göster
function showPreviousTestWarningForPersonalInfo(previousTest) {
    const testDate = new Date(previousTest.created).toLocaleDateString('tr-TR');
    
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
                    <p class="mb-2"><strong>Bu kişisel bilgilerle daha önce test yapılmış ve tamamlanmış.</strong></p>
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