package records

import (
	"context"

	"cardflow-backend/internal/crm/shared"
	"github.com/google/uuid"
)

// FileStore keeps file bytes outside the database (an S3-compatible bucket, D-188). Bytes are
// encrypted with the CRM's key before they leave the server.
type FileStore interface {
	PutObject(ctx context.Context, key string, data []byte, contentType string) error
	GetObject(ctx context.Context, key string) ([]byte, string, error)
}

// SetFileStore turns external file storage on (nil keeps files in the database).
func (h *Handler) SetFileStore(fs FileStore) { h.fileStore = fs }

// largeFileBytes: the per-file limit when files go to the bucket (evidence videos, scans).
const largeFileBytes = 100 << 20

func (h *Handler) fileLimit() int {
	if h.fileStore != nil {
		return largeFileBytes
	}
	return maxFileBytes
}

// putBlob stores a file's bytes: in the bucket (encrypted, returning its key and no inline
// bytes) or inline in the database.
func (h *Handler) putBlob(ctx context.Context, ws uuid.UUID, data []byte, ct string) (inline []byte, key string, err error) {
	if h.fileStore == nil {
		return data, "", nil
	}
	sealed, err := shared.Encrypt(h.cfg.EncryptionKey, data)
	if err != nil {
		return nil, "", err
	}
	key = "crm-files/" + ws.String() + "/" + uuid.NewString()
	if err := h.fileStore.PutObject(ctx, key, sealed, "application/octet-stream"); err != nil {
		return nil, "", err
	}
	return []byte{}, key, nil
}

// getBlob returns a file's bytes from wherever they are kept.
func (h *Handler) getBlob(ctx context.Context, inline []byte, key string) ([]byte, error) {
	if key == "" {
		return inline, nil
	}
	if h.fileStore == nil {
		return nil, shared.NotFound("file_not_found")
	}
	sealed, _, err := h.fileStore.GetObject(ctx, key)
	if err != nil {
		return nil, err
	}
	return shared.Decrypt(h.cfg.EncryptionKey, sealed)
}
