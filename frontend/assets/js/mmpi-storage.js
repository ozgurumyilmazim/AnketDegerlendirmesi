// MMPI test oturumu ve ilerleme depolama yardımcıları
// Aynı tarayıcıda yeni bir katılımcı testine başlandığında, önceki katılımcıya
// ait cevapların/session bilgilerinin yeni teste taşınmasını engeller.
(function (global) {
    // Tek bir test oturumuna ait olan ve yeni test başlarken temizlenmesi
    // gereken anahtarlar. Tamamlanmış testlerin listesi (mmpiCompletedTests)
    // geçmiş kayıt olarak bilinçli şekilde korunur.
    const SURVEY_SESSION_KEYS = [
        'mmpiTestProgress',
        'mmpiSessionCode',
        'mmpiParticipantToken',
        'mmpiTestResults',
        'mmpiTestStartTime',
        'mmpiTestEndTime',
        'mmpiTestId',
        'mmpiParticipantId',
        'kvkkConsent',
        'kvkkConsentDate'
    ];

    function clearSurveySession() {
        SURVEY_SESSION_KEYS.forEach(function (key) {
            try {
                localStorage.removeItem(key);
            } catch (e) {
                console.warn('localStorage temizlenemedi:', key, e);
            }
        });

        // Yönlendirme ipucu da oturuma ait; yeni testte tekrar gösterilebilir.
        try {
            sessionStorage.removeItem('mmpi_hint_dismissed');
        } catch (e) {
            console.warn('sessionStorage temizlenemedi:', e);
        }
    }

    function getCurrentParticipantTcNo() {
        try {
            const info = JSON.parse(localStorage.getItem('mmpiPersonalInfo') || '{}');
            return info.tcNo || null;
        } catch (e) {
            return null;
        }
    }

    function getCurrentParticipantId() {
        return localStorage.getItem('mmpiParticipantId');
    }

    // Kaydedilmiş ilerlemenin, şu anda formu dolduran katılımcıya ait olup
    // olmadığını kontrol eder. Eski kayıtlarda sahiplik bilgisi yoksa (tcNo /
    // participantId), geriye dönük uyumluluk için true döner; bu durumdaki
    // bayat kayıtlar yeni test başlatılırken clearSurveySession() ile silinir.
    function progressBelongsToCurrentParticipant(progress) {
        if (!progress) return false;

        if (progress.tcNo) {
            const currentTcNo = getCurrentParticipantTcNo();
            if (!currentTcNo) return false;
            return String(progress.tcNo) === String(currentTcNo);
        }

        if (progress.participantId) {
            const currentParticipantId = getCurrentParticipantId();
            if (!currentParticipantId) return false;
            return String(progress.participantId) === String(currentParticipantId);
        }

        return true;
    }

    global.MMPIStorage = {
        SURVEY_SESSION_KEYS: SURVEY_SESSION_KEYS,
        clearSurveySession: clearSurveySession,
        getCurrentParticipantTcNo: getCurrentParticipantTcNo,
        getCurrentParticipantId: getCurrentParticipantId,
        progressBelongsToCurrentParticipant: progressBelongsToCurrentParticipant
    };
})(window);
