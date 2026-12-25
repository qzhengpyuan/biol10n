package main

import (
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"testing"
	"time"
)

func newTestServer(t *testing.T) (*feedbackServer, http.Handler, string) {
	t.Helper()
	dir := t.TempDir()
	s := newFeedbackServer(dir)
	return s, s.handler(), dir
}

func doPost(t *testing.T, h http.Handler, ip, contentType, body string) *httptest.ResponseRecorder {
	t.Helper()
	req := httptest.NewRequest(http.MethodPost, "/feedback", strings.NewReader(body))
	req.Header.Set("Content-Type", contentType)
	if ip != "" {
		req.Header.Set("X-Forwarded-For", ip)
	}
	req.RemoteAddr = "127.0.0.1:12345"
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	return rec
}

func decodeResp(t *testing.T, rec *httptest.ResponseRecorder) feedbackResponse {
	t.Helper()
	var out feedbackResponse
	if err := json.Unmarshal(rec.Body.Bytes(), &out); err != nil {
		t.Fatalf("响应不是 JSON: %v (%s)", err, rec.Body.String())
	}
	return out
}

func samplePayload(records ...record) string {
	req := feedbackRequest{Tool: "BioL10n", Version: "0.21.0", SentAt: 1766688000000, Records: records}
	b, _ := json.Marshal(req)
	return string(b)
}

func sampleRecord() record {
	return record{
		Ts:    1766687000000,
		Kind:  "bad",
		Host:  "pubmed.ncbi.nlm.nih.gov",
		Path:  "/help/",
		URL:   "https://pubmed.ncbi.nlm.nih.gov/help/",
		Title: "Help",
		Site:  "pubmed",
		En:    "Hello `code` and ``` fence",
		Zh:    "你好 code 和围栏",
		Sel:   "main > p:nth-of-type(1)",
		Head:  "Search",
		Tag:   "p",
		Cls:   "help",
		Attr:  "placeholder",
		Ver:   "0.21.0",
		Dicts: []string{"ncbi", "pubmed"},
		N:     2,
		Note:  "line one\nline two",
		Src:   "mark",
	}
}

func TestHealth(t *testing.T) {
	_, h, _ := newTestServer(t)
	req := httptest.NewRequest(http.MethodGet, "/health", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 期望 200", rec.Code)
	}
	var body map[string]interface{}
	if err := json.Unmarshal(rec.Body.Bytes(), &body); err != nil || body["ok"] != true {
		t.Fatalf("health 响应异常: %s", rec.Body.String())
	}
}

func TestFeedbackWritesMarkdown(t *testing.T) {
	_, h, dir := newTestServer(t)
	rec1 := sampleRecord()
	rec2 := sampleRecord()
	rec2.Kind = "miss"
	rec2.Host = "www.ncbi.nlm.nih.gov"
	rec2.Zh = ""
	rec2.Note = ""
	rec2.Attr = ""
	rec := doPost(t, h, "203.0.113.9", "application/json; charset=utf-8", samplePayload(rec1, rec2))
	if rec.Code != http.StatusOK {
		t.Fatalf("状态码 = %d, 响应: %s", rec.Code, rec.Body.String())
	}
	out := decodeResp(t, rec)
	if !out.OK || out.Count != 2 || out.Duplicate {
		t.Fatalf("响应异常: %+v", out)
	}
	if !regexp.MustCompile(`^\d{8}-\d{6}-[0-9a-f]{8}$`).MatchString(out.ID) {
		t.Fatalf("编号格式异常: %q", out.ID)
	}
	entries, err := os.ReadDir(dir)
	if err != nil {
		t.Fatal(err)
	}
	if len(entries) != 1 || entries[0].Name() != out.ID+".md" {
		t.Fatalf("落盘文件异常: %v", entries)
	}
	raw, err := os.ReadFile(filepath.Join(dir, out.ID+".md"))
	if err != nil {
		t.Fatal(err)
	}
	md := string(raw)
	for _, want := range []string{
		"id: \"" + out.ID + "\"",
		"tool: \"BioL10n\"",
		"script_version: \"0.21.0\"",
		"record_count: 2",
		"  - \"pubmed.ncbi.nlm.nih.gov\"",
		"  - \"www.ncbi.nlm.nih.gov\"",
		"# BioL10n 反馈 ",
		"## 1. 误翻待改 · `pubmed.ncbi.nlm.nih.gov`",
		"## 2. 漏翻 · `www.ncbi.nlm.nih.gov`",
		"- 位置：`main > p:nth-of-type(1)`",
		"- 属性：`placeholder`",
		"- 重复标记：2 次",
		"````text",
		"Hello `code` and ``` fence",
		"line one line two",
		"## 原始提交",
	} {
		if !strings.Contains(md, want) {
			t.Fatalf("Markdown 缺少 %q", want)
		}
	}
}

func TestDuplicateReturnsSameID(t *testing.T) {
	_, h, dir := newTestServer(t)
	body := samplePayload(sampleRecord())
	first := decodeResp(t, doPost(t, h, "203.0.113.10", "application/json", body))
	second := decodeResp(t, doPost(t, h, "203.0.113.10", "application/json", body))
	if !first.OK || !second.OK || second.ID != first.ID || !second.Duplicate {
		t.Fatalf("重复提交应返回同一编号: first=%+v second=%+v", first, second)
	}
	entries, _ := os.ReadDir(dir)
	if len(entries) != 1 {
		t.Fatalf("重复提交不应多写文件: %v", entries)
	}
}

func TestFeedbackValidation(t *testing.T) {
	_, h, _ := newTestServer(t)
	tooMany := make([]record, 101)
	for i := range tooMany {
		tooMany[i] = sampleRecord()
		tooMany[i].Note = "n" + strconv.Itoa(i)
	}
	huge := sampleRecord()
	huge.Note = strings.Repeat("a", maxBodyBytes+10)
	valid := sampleRecord()
	noLetter := sampleRecord()
	noLetter.En = "12345"
	badHost := sampleRecord()
	badHost.Host = "bad host/path"
	cases := []struct {
		name   string
		method string
		ct     string
		body   string
		want   int
	}{
		{"GET /feedback", http.MethodGet, "", "", http.StatusMethodNotAllowed},
		{"wrong content type", http.MethodPost, "text/plain", samplePayload(valid), http.StatusUnsupportedMediaType},
		{"invalid json", http.MethodPost, "application/json", "{", http.StatusBadRequest},
		{"trailing json", http.MethodPost, "application/json", samplePayload(valid) + "{}", http.StatusBadRequest},
		{"wrong tool", http.MethodPost, "application/json", `{"tool":"Other","version":"1","records":[{"host":"a","en":"Hello"}]}`, http.StatusBadRequest},
		{"no records", http.MethodPost, "application/json", `{"tool":"BioL10n","version":"1","records":[]}`, http.StatusBadRequest},
		{"too many", http.MethodPost, "application/json", samplePayload(tooMany...), http.StatusBadRequest},
		{"missing en", http.MethodPost, "application/json", samplePayload(noLetter), http.StatusBadRequest},
		{"bad host", http.MethodPost, "application/json", samplePayload(badHost), http.StatusBadRequest},
		{"too large", http.MethodPost, "application/json", samplePayload(huge), http.StatusRequestEntityTooLarge},
	}
	for i, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			req := httptest.NewRequest(c.method, "/feedback", strings.NewReader(c.body))
			if c.ct != "" {
				req.Header.Set("Content-Type", c.ct)
			}
			req.Header.Set("X-Forwarded-For", "203.0.113."+strconv.Itoa(i+1))
			rec := httptest.NewRecorder()
			h.ServeHTTP(rec, req)
			if rec.Code != c.want {
				t.Fatalf("状态码 = %d, 期望 %d, 响应 %s", rec.Code, c.want, rec.Body.String())
			}
		})
	}
}

func TestRateLimiter(t *testing.T) {
	s, h, _ := newTestServer(t)
	s.limiter = &rateLimiter{
		perIP:        make(map[string][]time.Time),
		ipLimit:      2,
		ipWindow:     time.Hour,
		globalLimit:  100,
		globalWindow: 24 * time.Hour,
	}
	for i := 0; i < 2; i++ {
		r := sampleRecord()
		r.Note = "batch " + strconv.Itoa(i)
		if rec := doPost(t, h, "203.0.113.5", "application/json", samplePayload(r)); rec.Code != http.StatusOK {
			t.Fatalf("第 %d 次应通过，状态码 %d", i+1, rec.Code)
		}
	}
	third := sampleRecord()
	third.Note = "batch c"
	if rec := doPost(t, h, "203.0.113.5", "application/json", samplePayload(third)); rec.Code != http.StatusTooManyRequests {
		t.Fatalf("超过每 IP 限额应 429，实际 %d", rec.Code)
	}
	other := sampleRecord()
	other.Note = "batch d"
	if rec := doPost(t, h, "203.0.113.6", "application/json", samplePayload(other)); rec.Code != http.StatusOK {
		t.Fatalf("其他 IP 应不受影响，实际 %d", rec.Code)
	}
}

func TestNormalizeRecord(t *testing.T) {
	now := time.Date(2026, 12, 26, 0, 0, 0, 0, cst).UnixMilli()
	r := record{
		Host:  "  example.org  ",
		Path:  strings.Repeat("p", 400),
		En:    strings.Repeat("e", 2000),
		Zh:    strings.Repeat("中", 2000),
		Note:  strings.Repeat("n", 400),
		Kind:  "weird",
		N:     0,
		Ts:    now + 10*24*3600*1000,
		Dicts: []string{"a", "b", "c", "d", "e", "f", "g", "h", "i", "j"},
	}
	if err := normalizeRecord(&r, now); err != nil {
		t.Fatal(err)
	}
	if r.Host != "example.org" || len([]rune(r.Path)) != 300 || len([]rune(r.En)) != 1000 || len([]rune(r.Zh)) != 1000 || len([]rune(r.Note)) != 200 {
		t.Fatalf("截断异常: host=%q path=%d en=%d zh=%d note=%d", r.Host, len([]rune(r.Path)), len([]rune(r.En)), len([]rune(r.Zh)), len([]rune(r.Note)))
	}
	if r.Kind != "miss" || r.N != 1 || r.Ts != now || len(r.Dicts) != 8 {
		t.Fatalf("归一化异常: kind=%q n=%d ts=%d dicts=%d", r.Kind, r.N, r.Ts, len(r.Dicts))
	}
	bad := record{Host: "a/b", En: "Hello"}
	if err := normalizeRecord(&bad, now); err == nil {
		t.Fatal("含斜杠的 host 应被拒绝")
	}
	if err := normalizeRecord(&record{Host: "a.org", En: "123"}, now); err == nil {
		t.Fatal("不含英文字母的 en 应被拒绝")
	}
}

func TestMarkdownEscaping(t *testing.T) {
	now := time.Date(2026, 12, 26, 0, 35, 12, 0, cst)
	r := record{
		Host: "example.org",
		En:   "~~~~ ~~~ ``` ~~~",
		Zh:   "包含 ``` 和 [[链接]] 和 ![图](x)",
		Note: "a\\nc",
	}
	req := feedbackRequest{Tool: "BioL10n", Version: "0.21.0", Records: []record{r}}
	md := renderMarkdown("20261226-003512-abcdef01", &req, now)
	if !strings.Contains(md, "````text\n~~~~ ~~~ ``` ~~~\n````") {
		t.Fatalf("围栏长度不足以包住反引号/波浪线: %s", md)
	}
	if !strings.Contains(md, "received_at: \"2026-12-26T00:35:12+08:00\"") {
		t.Fatalf("时间格式异常: %s", md)
	}
	if !strings.Contains(md, "包含 ``` 和 [[链接]]") {
		t.Fatalf("原文内容丢失: %s", md)
	}
}
