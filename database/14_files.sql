-- Migration: file/media metadata for uploads
-- Stores metadata for files uploaded through upload_service.
-- Actual binaries are stored on disk and served by nginx from /uploads/.

CREATE TABLE IF NOT EXISTS public.files (
    id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    stored_path TEXT NOT NULL,
    url TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes BIGINT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    uploaded_by UUID REFERENCES public.users(id) ON DELETE SET NULL,
    created TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
    updated TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_files_created ON public.files (created DESC);
CREATE INDEX IF NOT EXISTS idx_files_category ON public.files (category);

-- Metadata is written by upload_service (DB owner), not by PostgREST clients.
-- Keep anon out completely; logged-in users may read metadata through PostgREST.
REVOKE ALL ON public.files FROM anon;
GRANT ALL ON public.files TO authenticated;

DROP TRIGGER IF EXISTS trg_files_updated ON public.files;
CREATE TRIGGER trg_files_updated
    BEFORE UPDATE ON public.files
    FOR EACH ROW
    EXECUTE FUNCTION public.update_updated_column();

INSERT INTO public.page_permissions (page_name, page_title, admin, psychologist)
VALUES ('settings-media', 'Medya Kütüphanesi', true, true)
ON CONFLICT (page_name) DO NOTHING;
