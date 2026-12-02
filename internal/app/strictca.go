package app

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/pem"
	"math/big"
)

// oidBasicConstraints is the X.509 basic constraints extension.
var oidBasicConstraints = asn1.ObjectIdentifier{2, 5, 29, 19}

// strictRoot returns a copy of a company root certificate that strict
// checking (OpenSSL's X509_V_FLAG_X509_STRICT, on in Python 3.13 and
// later, and in programs that start Python with -I -S so that nothing
// can switch it off, as Hermes's installer does) accepts: the same name,
// key and extensions, with the basic constraints marked critical. Many
// company roots leave them non-critical and fail with "Basic Constraints
// of CA cert not marked critical".
//
// A trust anchor is trusted by its name and key: OpenSSL does not check
// a root's signature on itself, so the copy need not (cannot) be signed
// by the company's key; it is signed by a throwaway key of the same kind,
// so that it is still seen as self-signed. Marking the constraints
// critical only narrows what the certificate allows.
//
// It returns "" when the certificate is not a self-signed CA whose basic
// constraints are non-critical (nothing to change), or can't be read.
func strictRoot(text string) string {
	b, _ := pem.Decode([]byte(text))
	if b == nil || b.Type != "CERTIFICATE" {
		return ""
	}
	c, err := x509.ParseCertificate(b.Bytes)
	// Self-signed: its own issuer (its signature isn't checked here: an
	// old root's SHA-1 is refused by Go, not by the systems that trust it).
	if err != nil || !c.IsCA || !bytes.Equal(c.RawSubject, c.RawIssuer) ||
		(len(c.AuthorityKeyId) > 0 && !bytes.Equal(c.AuthorityKeyId, c.SubjectKeyId)) {
		return ""
	}
	var extra []pkix.Extension
	found := false
	for _, e := range c.Extensions {
		if e.Id.Equal(oidBasicConstraints) {
			if e.Critical {
				return ""
			}
			found = true
			continue
		}
		extra = append(extra, e)
	}
	if !found {
		return ""
	}
	var key crypto.Signer
	switch pub := c.PublicKey.(type) {
	case *rsa.PublicKey:
		key, err = rsa.GenerateKey(rand.Reader, max(pub.N.BitLen(), 2048))
	case *ecdsa.PublicKey:
		key, err = ecdsa.GenerateKey(pub.Curve, rand.Reader)
	case ed25519.PublicKey:
		_, key, err = ed25519.GenerateKey(rand.Reader)
	default:
		return ""
	}
	if err != nil {
		return ""
	}
	t := &x509.Certificate{
		SerialNumber:          new(big.Int).Set(c.SerialNumber),
		RawSubject:            c.RawSubject,
		RawIssuer:             c.RawIssuer,
		NotBefore:             c.NotBefore,
		NotAfter:              c.NotAfter,
		SignatureAlgorithm:    c.SignatureAlgorithm,
		BasicConstraintsValid: true, // always written critical
		IsCA:                  true,
		MaxPathLen:            c.MaxPathLen,
		MaxPathLenZero:        c.MaxPathLenZero,
		// Every other extension as it was (key usage, key identifiers,
		// name constraints, …): these take the place of what Go would
		// otherwise make from the fields.
		ExtraExtensions: extra,
	}
	// The parent has no key of its own here: the throwaway one signs.
	parent := *t
	der, err := x509.CreateCertificate(rand.Reader, t, &parent, c.PublicKey, key)
	if err != nil {
		// The original's signature algorithm may not fit the throwaway
		// key's size or kind: let Go choose one of the same kind.
		t.SignatureAlgorithm = x509.UnknownSignatureAlgorithm
		parent = *t
		if der, err = x509.CreateCertificate(rand.Reader, t, &parent, c.PublicKey, key); err != nil {
			return ""
		}
	}
	return string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}))
}
