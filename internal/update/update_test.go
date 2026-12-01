package update

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestNewer(t *testing.T) {
	for _, c := range []struct {
		current, latest string
		want            bool
	}{
		{"0.9.0", "0.9.1", true},
		{"0.9.9", "0.10.0", true},
		{"1.0.0", "0.99.99", false},
		{"1.2.3", "1.2.3", false},
		{"1.2.3", "v1.3.0", true},
		{"dev", "9.9.9", false},  // a hand-made build is left alone
		{"1.0.0", "next", false}, // a tag that is not a version
		{"1.0", "1.0.1", false},
	} {
		if got := Newer(c.current, c.latest); got != c.want {
			t.Errorf("Newer(%q, %q) = %v, want %v", c.current, c.latest, got, c.want)
		}
	}
}

// The API refusing (its limit for an address a company's network shares):
// the newest release read off the release pages and the changelog instead.
func TestLatestFromPagesWhenAPIRefuses(t *testing.T) {
	mux := http.NewServeMux()
	mux.HandleFunc("/api", func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusForbidden)
		w.Write([]byte(`{"message":"API rate limit exceeded for 203.0.113.9."}`))
	})
	mux.HandleFunc("/web/releases/latest", func(w http.ResponseWriter, r *http.Request) {
		http.Redirect(w, r, "/web/releases/tag/v9.8.7", http.StatusFound)
	})
	mux.HandleFunc("/raw/v9.8.7/CHANGELOG.md", func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("# 바뀐 내용\n\n## 9.8.7\n\n- 고침: 이것\n\n## 9.8.6\n\n- 그전\n"))
	})
	ts := httptest.NewServer(mux)
	defer ts.Close()
	t.Setenv("BOXFORGE_UPDATE_API", ts.URL+"/api")
	t.Setenv("BOXFORGE_UPDATE_WEB", ts.URL+"/web")
	t.Setenv("BOXFORGE_UPDATE_RAW", ts.URL+"/raw")
	rel, err := Latest(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if rel.Version != "9.8.7" || rel.Notes != "- 고침: 이것" || !rel.HasProgram() || rel.asset != ts.URL+"/web/releases/download/v9.8.7/"+AssetName() {
		t.Fatalf("%+v", rel)
	}
	// Neither answering: both said.
	t.Setenv("BOXFORGE_UPDATE_WEB", ts.URL+"/nothing")
	if _, err := Latest(context.Background()); err == nil || !strings.Contains(err.Error(), "rate limit") {
		t.Fatalf("%v", err)
	}
}
