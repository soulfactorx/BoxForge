package app

import (
	"bytes"
	"crypto"
	"crypto/ecdsa"
	"crypto/ed25519"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha1"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/asn1"
	"encoding/pem"
	"math/big"
)

// The X.509 extensions strict checking asks of a CA.
var (
	oidBasicConstraints = asn1.ObjectIdentifier{2, 5, 29, 19}
	oidKeyUsage         = asn1.ObjectIdentifier{2, 5, 29, 15}
	oidSubjectKeyID     = asn1.ObjectIdentifier{2, 5, 29, 14}
)

// strictRoot returns a copy of a company root certificate that strict
// checking (OpenSSL's X509_V_FLAG_X509_STRICT, on in Python 3.13 and
// later, and in programs that start Python with -I -S so that nothing
// can switch it off, as Hermes's installer does) accepts. What it asks of
// a CA certificate, and many company roots don't have:
//
//   - basic constraints, marked critical ("Basic Constraints of CA cert
//     not marked critical"; an old version 1 root has none at all);
//   - a key usage ("CA cert does not include key usage extension"): the
//     copy gets the one a CA needs (certificate and CRL signing, and
//     digital signature);
//   - a subject key identifier ("Subject Key Identifier missing"): the
//     SHA-1 of the key, as RFC 5280 and OpenSSL make it, which is what the
//     certificates it issued name as their issuer's.
//
// Everything else is as it was: the same name, key, validity and other
// extensions. A trust anchor is trusted by its name and key: OpenSSL (and
// GnuTLS, and Go) don't check a root's signature on itself, so the copy
// need not (cannot) be signed by the company's key; it is signed by a
// throwaway key of the same kind, so that it is still seen as
// self-signed. What is added only narrows what the certificate allows.
//
// It returns "" when the certificate is not a self-signed root, already
// passes, or can't be read.
func strictRoot(text string) string {
	b, _ := pem.Decode([]byte(text))
	if b == nil || b.Type != "CERTIFICATE" {
		return ""
	}
	c, err := x509.ParseCertificate(b.Bytes)
	// Self-signed: its own issuer (its signature isn't checked here: an
	// old root's SHA-1 is refused by Go, not by the systems that trust it).
	// A version 1 root has no basic constraints and is a CA all the same.
	if err != nil || !(c.IsCA || c.Version == 1) || !bytes.Equal(c.RawSubject, c.RawIssuer) ||
		(len(c.AuthorityKeyId) > 0 && !bytes.Equal(c.AuthorityKeyId, c.SubjectKeyId)) {
		return ""
	}
	var extra []pkix.Extension
	bcCritical, hasKU, hasSKI := false, false, false
	for _, e := range c.Extensions {
		switch {
		case e.Id.Equal(oidBasicConstraints):
			bcCritical = e.Critical
			continue
		case e.Id.Equal(oidKeyUsage):
			hasKU = true
		case e.Id.Equal(oidSubjectKeyID):
			hasSKI = true
		}
		extra = append(extra, e)
	}
	if bcCritical && hasKU && hasSKI {
		return ""
	}
	if !hasKU {
		v, _ := asn1.Marshal(asn1.BitString{Bytes: []byte{0x86}, BitLength: 7}) // digitalSignature, keyCertSign, cRLSign
		extra = append(extra, pkix.Extension{Id: oidKeyUsage, Critical: true, Value: v})
	}
	if !hasSKI {
		var spki struct {
			Algorithm pkix.AlgorithmIdentifier
			Key       asn1.BitString
		}
		if _, err := asn1.Unmarshal(c.RawSubjectPublicKeyInfo, &spki); err != nil {
			return ""
		}
		sum := sha1.Sum(spki.Key.Bytes)
		v, _ := asn1.Marshal(sum[:])
		extra = append(extra, pkix.Extension{Id: oidSubjectKeyID, Value: v})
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
