package main

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"mime"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"time"
	"unicode/utf8"
)

const (
	maxBodyBytes    = 512 << 10
	maxRecords      = 100
	maxPerIPPerHour = 30
	maxGlobalPerDay = 300
)

var cst = time.FixedZone("CST", 8*3600)

type record struct {
	Ts    int64    `json:"ts,omitempty"`
	Kind  string   `json:"kind,omitempty"`
	Host  string   `json:"host"`
	Path  string   `json:"path,omitempty"`
	URL   string   `json:"url,omitempty"`
	Title string   `json:"title,omitempty"`
	Site  string   `json:"site,omitempty"`
	En    string   `json:"en"`
	Zh    string   `json:"zh,omitempty"`
	Sel   string   `json:"sel,omitempty"`
	Head  string   `json:"head,omitempty"`
	Tag   string   `json:"tag,omitempty"`
	Cls   string   `json:"cls,omitempty"`
	Attr  string   `json:"attr,omitempty"`
	Ver   string   `json:"ver,omitempty"`
	Dicts []string `json:"dicts,omitempty"`
	N     int      `json:"n,omitempty"`
	Note  string   `json:"note,omitempty"`
	Src   string   `json:"src,omitempty"`
	Scan  string   `json:"scan,omitempty"`
}

type feedbackRequest struct {
	Tool    string   `json:"tool"`
	Version string   `json:"version"`
	SentAt  int64    `json:"sentAt,omitempty"`
	Records []record `json:"records"`
}

type feedbackResponse struct {
	OK        bool   `json:"ok"`
	ID        string `json:"id,omitempty"`
	Count     int    `json:"count,omitempty"`
	Duplicate bool   `json:"duplicate,omitempty"`
	Error     string `json:"error,omitempty"`
}

type rateLimiter struct {
	mu           sync.Mutex
	perIP        map[string][]time.Time
	global       []time.Time
	ipLimit      int
	ipWindow     time.Duration
	globalLimit  int
	globalWindow time.Duration
}

func newRateLimiter() *rateLimiter {
	return &rateLimiter{
		perIP:        make(map[string][]time.Time),
		ipLimit:      maxPerIPPerHour,
		ipWindow:     time.Hour,
		globalLimit:  maxGlobalPerDay,
		globalWindow: 24 * time.Hour,
	}
}

func pruneTimes(list []time.Time, cutoff time.Time) []time.Time {
	i := 0
	for i < len(list) && list[i].Before(cutoff) {
		i++
	}
	if i == 0 {
		return list
	}
	if i == len(list) {
		return nil
	}
	return append(list[:0], list[i:]...)
}

func (l *rateLimiter) allow(key string, now time.Time) bool {
	l.mu.Lock()
	defer l.mu.Unlock()
	cutIP := now.Add(-l.ipWindow)
	list := pruneTimes(l.perIP[key], cutIP)
	if len(list) >= l.ipLimit {
		l.perIP[key] = list
		return false
	}
	cutGlobal := now.Add(-l.globalWindow)
	l.global = pruneTimes(l.global, cutGlobal)
	if len(l.global) >= l.globalLimit {
		l.perIP[key] = list
		return false
	}
	l.perIP[key] = append(list, now)
	l.global = append(l.global, now)
	if len(l.perIP) > 1024 {
		for k, v := range l.perIP {
			v = pruneTimes(v, cutIP)
			if len(v) == 0 {
				delete(l.perIP, k)
			} else {
				l.perIP[k] = v
			}
		}
	}
	return true
}

type seenEntry struct {
	id string
	at time.Time
}

type feedbackServer struct {
	dataDir string
	limiter *rateLimiter
	mu      sync.Mutex
	seen    map[string]seenEntry
}

func newFeedbackServer(dataDir string) *feedbackServer {
	return &feedbackServer{
		dataDir: dataDir,
		limiter: newRateLimiter(),
		seen:    make(map[string]seenEntry),
	}
}

func writeJSON(w http.ResponseWriter, status int, v interface{}) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeErr(w http.ResponseWriter, status int, msg string) {
	writeJSON(w, status, feedbackResponse{OK: false, Error: msg})
}

func clientIP(r *http.Request) string {
	if xff := r.Header.Get("X-Forwarded-For"); xff != "" {
		first := strings.TrimSpace(strings.Split(xff, ",")[0])
		if ip := net.ParseIP(first); ip != nil {
			return ip.String()
		}
	}
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		if ip := net.ParseIP(host); ip != nil {
			return ip.String()
		}
		return host
	}
	return r.RemoteAddr
}

func clipRunes(s string, max int) string {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) <= max {
		return s
	}
	return string([]rune(s)[:max])
}

func hasASCIILetter(s string) bool {
	for i := 0; i < len(s); i++ {
		c := s[i]
		if (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') {
			return true
		}
	}
	return false
}

func normalizeRecord(r *record, nowMs int64) error {
	r.Host = clipRunes(r.Host, 120)
	if r.Host == "" || strings.ContainsAny(r.Host, " /\\") {
		return errors.New("host 缺失或无效")
	}
	r.Path = clipRunes(r.Path, 300)
	r.URL = clipRunes(r.URL, 400)
	r.Title = clipRunes(r.Title, 120)
	r.Site = clipRunes(r.Site, 40)
	r.En = clipRunes(r.En, 1000)
	if r.En == "" || !hasASCIILetter(r.En) {
		return errors.New("缺少英文原文")
	}
	r.Zh = clipRunes(r.Zh, 1000)
	r.Sel = clipRunes(r.Sel, 500)
	r.Head = clipRunes(r.Head, 80)
	r.Tag = clipRunes(r.Tag, 20)
	r.Cls = clipRunes(r.Cls, 80)
	r.Attr = clipRunes(r.Attr, 20)
	r.Ver = clipRunes(r.Ver, 20)
	r.Note = clipRunes(r.Note, 200)
	r.Src = clipRunes(r.Src, 20)
	r.Scan = clipRunes(r.Scan, 80)
	switch r.Kind {
	case "miss", "bad", "attr":
	default:
		r.Kind = "miss"
	}
	if r.N < 1 {
		r.N = 1
	}
	if r.N > 9999 {
		r.N = 9999
	}
	if r.Ts <= 0 || r.Ts > nowMs+24*3600*1000 {
		r.Ts = nowMs
	}
	if len(r.Dicts) > 8 {
		r.Dicts = r.Dicts[:8]
	}
	dicts := make([]string, 0, len(r.Dicts))
	for _, d := range r.Dicts {
		if d = clipRunes(d, 40); d != "" {
			dicts = append(dicts, d)
		}
	}
	r.Dicts = dicts
	return nil
}

func fingerprint(version string, records []record) string {
	h := sha256.New()
	_, _ = h.Write([]byte(version))
	_, _ = h.Write([]byte{0})
	b, _ := json.Marshal(records)
	_, _ = h.Write(b)
	return hex.EncodeToString(h.Sum(nil))
}

func newID(now time.Time) (string, error) {
	var b [4]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	return now.In(cst).Format("20060102-150405") + "-" + hex.EncodeToString(b[:]), nil
}

func quoteYAML(s string) string {
	return strconv.Quote(s)
}

func longestBacktickRun(s string) int {
	best, cur := 0, 0
	for i := 0; i < len(s); i++ {
		if s[i] == '`' {
			cur++
			if cur > best {
				best = cur
			}
		} else {
			cur = 0
		}
	}
	return best
}

func inlineCode(s string) string {
	s = strings.Join(strings.Fields(s), " ")
	if s == "" {
		return ""
	}
	fence := strings.Repeat("`", longestBacktickRun(s)+1)
	if strings.HasPrefix(s, "`") || strings.HasSuffix(s, "`") || strings.HasPrefix(s, " ") || strings.HasSuffix(s, " ") {
		return fence + " " + s + " " + fence
	}
	return fence + s + fence
}

func fencedBlock(s string) string {
	if strings.TrimSpace(s) == "" {
		return ""
	}
	n := longestBacktickRun(s) + 1
	if n < 3 {
		n = 3
	}
	fence := strings.Repeat("`", n)
	return fence + "text\n" + s + "\n" + fence
}

func kindLabel(k string) string {
	switch k {
	case "bad":
		return "误翻待改"
	case "attr":
		return "属性未翻"
	default:
		return "漏翻"
	}
}

func srcLabel(s string) string {
	switch s {
	case "selection":
		return "选区"
	case "card":
		return "原文卡片"
	case "import":
		return "导入"
	case "legacy":
		return "旧记录"
	case "scan":
		return "扫页"
	default:
		return "标记"
	}
}

func renderMarkdown(id string, req *feedbackRequest, received time.Time) string {
	var b strings.Builder
	version := req.Version
	if version == "" {
		version = "?"
	}
	hosts := make([]string, 0, 4)
	seenHost := make(map[string]bool)
	for _, r := range req.Records {
		if !seenHost[r.Host] {
			seenHost[r.Host] = true
			hosts = append(hosts, r.Host)
		}
	}
	sort.Strings(hosts)
	b.WriteString("---\n")
	b.WriteString("id: " + quoteYAML(id) + "\n")
	b.WriteString("tool: " + quoteYAML("BioL10n") + "\n")
	b.WriteString("script_version: " + quoteYAML(version) + "\n")
	b.WriteString("received_at: " + quoteYAML(received.In(cst).Format(time.RFC3339)) + "\n")
	b.WriteString("record_count: " + strconv.Itoa(len(req.Records)) + "\n")
	b.WriteString("hosts:\n")
	for _, h := range hosts {
		b.WriteString("  - " + quoteYAML(h) + "\n")
	}
	b.WriteString("---\n\n")
	fmt.Fprintf(&b, "# BioL10n 反馈 %s\n\n", received.In(cst).Format("2006-01-02 15:04:05"))
	fmt.Fprintf(&b, "- 编号：%s\n- 脚本版本：%s\n- 记录数：%d\n\n", inlineCode(id), inlineCode(version), len(req.Records))
	for i, r := range req.Records {
		fmt.Fprintf(&b, "## %d. %s · %s\n\n", i+1, kindLabel(r.Kind), inlineCode(r.Host))
		if r.URL != "" {
			fmt.Fprintf(&b, "- 页面：%s\n", inlineCode(r.URL))
		} else if r.Path != "" {
			fmt.Fprintf(&b, "- 页面：%s\n", inlineCode(r.Path))
		}
		if r.Title != "" {
			fmt.Fprintf(&b, "- 页标题：%s\n", inlineCode(r.Title))
		}
		if r.Sel != "" {
			fmt.Fprintf(&b, "- 位置：%s\n", inlineCode(r.Sel))
		}
		if r.Attr != "" {
			fmt.Fprintf(&b, "- 属性：%s\n", inlineCode(r.Attr))
		}
		if r.Head != "" {
			fmt.Fprintf(&b, "- 最近标题：%s\n", inlineCode(r.Head))
		}
		if r.Src != "" {
			fmt.Fprintf(&b, "- 记录来源：%s\n", srcLabel(r.Src))
		}
		if r.Site != "" {
			fmt.Fprintf(&b, "- 站点 id：%s\n", inlineCode(r.Site))
		}
		if r.Ts > 0 {
			fmt.Fprintf(&b, "- 记录时间：%s\n", time.UnixMilli(r.Ts).In(cst).Format("2006-01-02 15:04:05"))
		}
		if r.N > 1 {
			fmt.Fprintf(&b, "- 重复标记：%d 次\n", r.N)
		}
		if len(r.Dicts) > 0 {
			fmt.Fprintf(&b, "- 词库：%s\n", inlineCode(strings.Join(r.Dicts, ", ")))
		}
		b.WriteString("\n原文：\n\n")
		b.WriteString(fencedBlock(r.En) + "\n\n")
		if r.Zh != "" {
			b.WriteString("当前译文：\n\n")
			b.WriteString(fencedBlock(r.Zh) + "\n\n")
		}
		if r.Note != "" {
			b.WriteString("备注：\n\n")
			b.WriteString(fencedBlock(r.Note) + "\n\n")
		}
	}
	b.WriteString("## 原始提交\n\n")
	raw, _ := json.MarshalIndent(req, "", "  ")
	b.WriteString(fencedBlock(string(raw)) + "\n")
	return b.String()
}

func (s *feedbackServer) writeSubmission(id, content string) error {
	tmp := filepath.Join(s.dataDir, "."+id+".tmp")
	final := filepath.Join(s.dataDir, id+".md")
	f, err := os.OpenFile(tmp, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o664)
	if err != nil {
		return err
	}
	ok := false
	defer func() {
		_ = f.Close()
		if !ok {
			_ = os.Remove(tmp)
		}
	}()
	if _, err := io.WriteString(f, content); err != nil {
		return err
	}
	if err := f.Sync(); err != nil {
		return err
	}
	if err := f.Close(); err != nil {
		return err
	}
	if err := os.Rename(tmp, final); err != nil {
		return err
	}
	ok = true
	return nil
}

func (s *feedbackServer) handleHealth(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		writeErr(w, http.StatusMethodNotAllowed, "只接受 GET")
		return
	}
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	_, _ = io.WriteString(w, "{\"ok\":true}\n")
}

func (s *feedbackServer) handleFeedback(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", "POST")
		writeErr(w, http.StatusMethodNotAllowed, "只接受 POST")
		return
	}
	mt, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil || mt != "application/json" {
		writeErr(w, http.StatusUnsupportedMediaType, "Content-Type 必须是 application/json")
		return
	}
	now := time.Now()
	if !s.limiter.allow(clientIP(r), now) {
		w.Header().Set("Retry-After", "600")
		writeErr(w, http.StatusTooManyRequests, "提交太频繁，请稍后再试")
		return
	}
	r.Body = http.MaxBytesReader(w, r.Body, maxBodyBytes)
	var req feedbackRequest
	dec := json.NewDecoder(r.Body)
	if err := dec.Decode(&req); err != nil {
		var mbe *http.MaxBytesError
		if errors.As(err, &mbe) {
			writeErr(w, http.StatusRequestEntityTooLarge, "内容过大")
			return
		}
		writeErr(w, http.StatusBadRequest, "JSON 解析失败")
		return
	}
	if err := dec.Decode(&struct{}{}); err != io.EOF {
		writeErr(w, http.StatusBadRequest, "只接受一个 JSON 对象")
		return
	}
	if req.Tool != "BioL10n" {
		writeErr(w, http.StatusBadRequest, "tool 必须是 BioL10n")
		return
	}
	if len(req.Records) == 0 {
		writeErr(w, http.StatusBadRequest, "没有记录")
		return
	}
	if len(req.Records) > maxRecords {
		writeErr(w, http.StatusBadRequest, fmt.Sprintf("一次最多 %d 条记录", maxRecords))
		return
	}
	req.Version = clipRunes(req.Version, 20)
	nowMs := now.UnixMilli()
	for i := range req.Records {
		if err := normalizeRecord(&req.Records[i], nowMs); err != nil {
			writeErr(w, http.StatusBadRequest, fmt.Sprintf("records[%d]: %v", i, err))
			return
		}
	}
	fp := fingerprint(req.Version, req.Records)
	s.mu.Lock()
	defer s.mu.Unlock()
	if e, ok := s.seen[fp]; ok && now.Sub(e.at) < 24*time.Hour {
		writeJSON(w, http.StatusOK, feedbackResponse{OK: true, ID: e.id, Count: len(req.Records), Duplicate: true})
		return
	}
	id, err := newID(now)
	if err != nil {
		log.Printf("feedback id failed: %v", err)
		writeErr(w, http.StatusInternalServerError, "服务器错误")
		return
	}
	content := renderMarkdown(id, &req, now)
	if err := s.writeSubmission(id, content); err != nil {
		log.Printf("feedback write failed id=%s: %v", id, err)
		writeErr(w, http.StatusInternalServerError, "保存失败")
		return
	}
	s.seen[fp] = seenEntry{id: id, at: now}
	if len(s.seen) > 500 {
		for k, e := range s.seen {
			if now.Sub(e.at) >= 24*time.Hour {
				delete(s.seen, k)
			}
		}
	}
	log.Printf("feedback id=%s count=%d version=%s", id, len(req.Records), req.Version)
	writeJSON(w, http.StatusOK, feedbackResponse{OK: true, ID: id, Count: len(req.Records)})
}

func (s *feedbackServer) handler() http.Handler {
	mux := http.NewServeMux()
	mux.HandleFunc("/health", s.handleHealth)
	mux.HandleFunc("/feedback", s.handleFeedback)
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Cache-Control", "no-store")
		w.Header().Set("X-Content-Type-Options", "nosniff")
		mux.ServeHTTP(w, r)
	})
}

func envOr(key, fallback string) string {
	if v := os.Getenv(key); v != "" {
		return v
	}
	return fallback
}

func main() {
	syscall.Umask(0o002)
	dataDir := envOr("DATA_DIR", "/data")
	addr := envOr("LISTEN_ADDR", ":8099")
	if err := os.MkdirAll(dataDir, 0o775); err != nil {
		log.Fatalf("data dir: %v", err)
	}
	srv := newFeedbackServer(dataDir)
	httpSrv := &http.Server{
		Addr:              addr,
		Handler:           srv.handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    16 << 10,
	}
	log.Printf("biol10n feedback listening on %s, data dir %s", addr, dataDir)
	log.Fatal(httpSrv.ListenAndServe())
}
