---
layout: default
title: "Stats"
permalink: /stats/
position: 5
seo_description: "The Playability Report in statistics: every review, verdict, word, platform and playtest counted."
---

{% comment %}
  Every figure below is computed at build time from the review pages themselves,
  so the page can never drift from the archive. The assigns all live up here
  rather than inside their sections: the layout now interleaves sections (the
  records block leans on the platform and genre groupings), and Liquid assigns
  only flow downwards.
{% endcomment %}
{% assign all_reviews = site.pages | where: "layout", "review" %}
{% assign total = all_reviews.size %}
{% assign rec_count = all_reviews | where: "verdict", "recommended" | size %}
{% assign unsure_count = all_reviews | where: "verdict", "not-sure" | size %}
{% assign notrec_count = all_reviews | where: "verdict", "not-recommended" | size %}
{% assign total_words = 0 %}
{% for r in all_reviews %}{% assign r_wc = r.content | strip_html | number_of_words %}{% assign total_words = total_words | plus: r_wc %}{% endfor %}
{% assign avg_words = total_words | divided_by: total %}
{% assign total_minutes = total_words | divided_by: 200 %}
{% assign total_hours = total_minutes | divided_by: 60.0 | round %}


{% comment %} Genre count mirrors the homepage: front matter stores
   comma-separated combinations, so split and dedupe to count the
   actual genres behind them. {% endcomment %}
{% assign genre_combos = all_reviews | map: "genre" | join: "," | downcase | split: "," %}
{% assign genre_set = "" %}
{% for combo in genre_combos %}
    {% assign g = combo | strip %}
    {% unless g == "" or genre_set contains g %}
        {% capture genre_set %}{{ genre_set }}|{{ g }}{% endcapture %}
    {% endunless %}
{% endfor %}
{% assign genre_count = genre_set | split: "|" | size | minus: 1 %}

{% assign platform_groups = all_reviews | group_by: "platform" | sort: "size" | reverse %}
{% assign genre_groups = all_reviews | group_by: "genre" | sort: "size" | reverse %}
{% comment %} The share bars show the top five plus one Other slice, so a single
   dominant platform cannot flatten the rest. Other is every remaining group. {% endcomment %}
{% assign platform_other = 0 %}
{% for g in platform_groups offset: 5 %}{% assign platform_other = platform_other | plus: g.size %}{% endfor %}
{% assign platform_other_n = platform_groups.size | minus: 5 %}
{% assign genre_other = 0 %}
{% for g in genre_groups offset: 5 %}{% assign genre_other = genre_other | plus: g.size %}{% endfor %}
{% assign year_groups = all_reviews | group_by_exp: "r", "r.date | date: '%Y'" | sort: "name" %}
{% assign max_year_count = 1 %}
{% for g in year_groups %}{% if g.size > max_year_count %}{% assign max_year_count = g.size %}{% endif %}{% endfor %}
{% assign decade_groups = all_reviews | group_by_exp: "r", "r.release_year | divided_by: 10 | times: 10" | sort: "name" %}
{% assign max_decade = decade_groups | sort: "size" | reverse %}

{% assign earliest = all_reviews | sort: "date" | first %}
{% assign latest = all_reviews | sort: "date" | last %}
{% assign longest = nil %}
{% assign longest_w = 0 %}
{% for r in all_reviews %}
    {% assign r_wc = r.content | strip_html | number_of_words %}
    {% if r_wc > longest_w %}{% assign longest_w = r_wc %}{% assign longest = r %}{% endif %}
{% endfor %}
{% assign month_groups = all_reviews | group_by_exp: "r", "r.date | date: '%Y-%m'" | sort: "size" | reverse %}
{% assign busiest = month_groups.first %}
{% assign busiest_parts = busiest.name | split: "-" %}
{% assign month_names = "January,February,March,April,May,June,July,August,September,October,November,December" | split: "," %}
{% assign busiest_m = busiest_parts[1] | plus: 0 %}
{% assign busiest_idx = busiest_m | minus: 1 %}

{% assign rec_pct_exact = rec_count | times: 100.0 | divided_by: total %}
{% assign unsure_pct = unsure_count | times: 100.0 | divided_by: total %}
{% assign notrec_pct = notrec_count | times: 100.0 | divided_by: total %}

{% comment %} Largest-remainder rounding. Rounding each share on its own gives
   totals like 97 + 1 + 1 = 99, so instead floor all three, then hand the
   leftover points to whichever shares were rounded down hardest. The three
   labels are then guaranteed to add up to exactly 100 while each stays within
   one point of its true share. {% endcomment %}
{% assign rec_floor = rec_pct_exact | floor %}
{% assign unsure_floor = unsure_pct | floor %}
{% assign notrec_floor = notrec_pct | floor %}
{% assign leftover = 100 | minus: rec_floor | minus: unsure_floor | minus: notrec_floor %}
{% assign rem_rec = rec_pct_exact | minus: rec_floor | times: 1000 | round %}
{% assign rem_unsure = unsure_pct | minus: unsure_floor | times: 1000 | round %}
{% assign rem_notrec = notrec_pct | minus: notrec_floor | times: 1000 | round %}
{% assign rec_shown = rec_floor %}
{% assign unsure_shown = unsure_floor %}
{% assign notrec_shown = notrec_floor %}
{% if leftover > 0 %}
    {% for i in (1..leftover) %}
        {% assign top_key = rem_rec %}
        {% assign top_name = "rec" %}
        {% if rem_unsure > top_key %}{% assign top_key = rem_unsure %}{% assign top_name = "unsure" %}{% endif %}
        {% if rem_notrec > top_key %}{% assign top_key = rem_notrec %}{% assign top_name = "notrec" %}{% endif %}
        {% case top_name %}
            {% when "rec" %}{% assign rec_shown = rec_shown | plus: 1 %}{% assign rem_rec = -1 %}
            {% when "unsure" %}{% assign unsure_shown = unsure_shown | plus: 1 %}{% assign rem_unsure = -1 %}
            {% else %}{% assign notrec_shown = notrec_shown | plus: 1 %}{% assign rem_notrec = -1 %}
        {% endcase %}
    {% endfor %}
{% endif %}

<div class="isolated-cinematic-card">
    <div class="billboard-overlay"></div>
    <div class="billboard-title-card">
        <h1>The Numbers</h1>
        <p class="billboard-subtitle">The whole archive, counted</p>
    </div>
</div>

<div class="numbers-page">

    <div class="numbers-grid">

        <section class="numbers-section">
            <h2 class="numbers-section-title">Archive totals</h2>
            <div class="about-milestones" role="list" aria-label="Archive totals">
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ total }}</span>
                    <span class="milestone-label">games reviewed</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ site.data.stats.games_completed }}</span>
                    <span class="milestone-label">games completed</span>
                    <span class="milestone-sub">{{ site.data.stats.games_completed_unique }} unique games + {{ site.data.stats.revisits }} revisits</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ total_words }}</span>
                    <span class="milestone-label">words written</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ avg_words }}</span>
                    <span class="milestone-label">avg words per review</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ rec_shown }}%</span>
                    <span class="milestone-label">recommended</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ genre_count }}</span>
                    <span class="milestone-label">genres explored</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">{{ platform_groups.size }}</span>
                    <span class="milestone-label">platforms covered</span>
                </div>
                <div class="milestone-card" role="listitem">
                    <span class="milestone-num">≈ {{ total_hours }}h</span>
                    <span class="milestone-label">of reading aloud</span>
                </div>
            </div>
        </section>

        <section class="numbers-section">
            <h2 class="numbers-section-title">Records</h2>
            <div class="numbers-records">
                <div class="numbers-record">
                    <span class="numbers-record-kicker">Longest review</span>
                    <p class="numbers-record-value"><a href="{{ longest.url | relative_url }}">{{ longest.game_title }}</a></p>
                    <p class="numbers-record-meta">{{ longest_w }} words</p>
                </div>
                <div class="numbers-record">
                    <span class="numbers-record-kicker">Busiest month</span>
                    <p class="numbers-record-value">{{ month_names[busiest_idx] }} {{ busiest_parts[0] }}</p>
                    <p class="numbers-record-meta">{{ busiest.size }} reviews published</p>
                </div>
                <div class="numbers-record">
                    <span class="numbers-record-kicker">First review</span>
                    <p class="numbers-record-value"><a href="{{ earliest.url | relative_url }}">{{ earliest.game_title }}</a></p>
                    <p class="numbers-record-meta">{{ earliest.date | date: "%-d %B %Y" }}</p>
                </div>
                <div class="numbers-record">
                    <span class="numbers-record-kicker">Latest review</span>
                    <p class="numbers-record-value"><a href="{{ latest.url | relative_url }}">{{ latest.game_title }}</a></p>
                    <p class="numbers-record-meta">{{ latest.date | date: "%-d %B %Y" }}</p>
                </div>
                <div class="numbers-record">
                    <span class="numbers-record-kicker">Most covered platform</span>
                    <p class="numbers-record-value">{{ platform_groups.first.name }}</p>
                    <p class="numbers-record-meta">{{ platform_groups.first.size }} reviews</p>
                </div>
                <div class="numbers-record">
                    <span class="numbers-record-kicker">Signature genre</span>
                    <p class="numbers-record-value">{{ genre_groups.first.name }}</p>
                    <p class="numbers-record-meta">{{ genre_groups.first.size }} reviews</p>
                </div>
            </div>
        </section>

        <section class="numbers-section numbers-section--full">
            <h2 class="numbers-section-title">Reviews per year</h2>
            <div class="numbers-years" role="img"
                 aria-label="Reviews written per year: {% for g in year_groups %}{{ g.name }}: {{ g.size }}{% unless forloop.last %}, {% endunless %}{% endfor %}">
                {% for g in year_groups %}
                <div class="activity-col" style="--h: {{ g.size | times: 100 | divided_by: max_year_count }}%;">
                    <div class="activity-track">
                        <div class="activity-bar"></div>
                        <span class="activity-count">{{ g.size }}</span>
                    </div>
                    <span class="activity-year">{{ g.name }}</span>
                </div>
                {% endfor %}
            </div>
        </section>

        <section class="numbers-section">
            <h2 class="numbers-section-title">Verdicts</h2>
            <div class="numbers-bars">
                <div class="numbers-bar-row">
                    <span class="numbers-bar-label">✓ Recommended</span>
                    <div class="numbers-bar-track"><div class="numbers-bar-fill numbers-bar-fill--rec" style="width: {{ rec_pct_exact }}%;"></div></div>
                    <span class="numbers-bar-count">{{ rec_count }} · {{ rec_shown }}%</span>
                </div>
                <div class="numbers-bar-row">
                    <span class="numbers-bar-label">– Not sure</span>
                    <div class="numbers-bar-track"><div class="numbers-bar-fill numbers-bar-fill--unsure" style="width: {{ unsure_pct }}%;"></div></div>
                    <span class="numbers-bar-count">{{ unsure_count }} · {{ unsure_shown }}%</span>
                </div>
                <div class="numbers-bar-row">
                    <span class="numbers-bar-label">✗ Not recommended</span>
                    <div class="numbers-bar-track"><div class="numbers-bar-fill numbers-bar-fill--notrec" style="width: {{ notrec_pct }}%;"></div></div>
                    <span class="numbers-bar-count">{{ notrec_count }} · {{ notrec_shown }}%</span>
                </div>
            </div>
            <p class="numbers-note">Rounded to whole numbers so the three shares total 100%.</p>
        </section>

        <section class="numbers-section">
            <h2 class="numbers-section-title">Eras played</h2>
            <div class="numbers-bar-list">
                {% for g in decade_groups %}
                <div class="numbers-bar-row">
                    <span class="numbers-bar-label">{{ g.name }}s</span>
                    <div class="numbers-bar-track"><div class="numbers-bar-fill" style="width: {{ g.size | times: 100.0 | divided_by: max_decade.first.size }}%;"></div></div>
                    <span class="numbers-bar-count">{{ g.size }}</span>
                </div>
                {% endfor %}
            </div>
        </section>

        <section class="numbers-section">
            <h2 class="numbers-section-title">Platforms covered</h2>
            <div class="numbers-share" role="img"
                 aria-label="Share of {{ total }} reviews: {% for g in platform_groups limit: 5 %}{{ g.name }} {{ g.size }}, {% endfor %}Other {{ platform_other }}.">
                {% for g in platform_groups limit: 5 %}
                <span class="numbers-share-seg" style="width: {{ g.size | times: 100.0 | divided_by: total }}%;"></span>
                {% endfor %}
                {% if platform_other > 0 %}
                <span class="numbers-share-seg numbers-share-seg--other" style="width: {{ platform_other | times: 100.0 | divided_by: total }}%;"></span>
                {% endif %}
            </div>
            <div class="numbers-legend">
                {% for g in platform_groups limit: 5 %}
                <span class="numbers-legend-item"><span class="numbers-legend-dot numbers-legend-dot--{{ forloop.index }}"></span>{{ g.name }}<strong>{{ g.size }}</strong></span>
                {% endfor %}
                {% if platform_other > 0 %}
                <span class="numbers-legend-item"><span class="numbers-legend-dot numbers-legend-dot--other"></span>Other<strong>{{ platform_other }}</strong></span>
                {% endif %}
            </div>
            {% if platform_other_n > 0 %}
            <p class="numbers-rest"><strong>Also covered</strong>
                {% for g in platform_groups offset: 5 %}{{ g.name }} {{ g.size }}{% unless forloop.last %} &middot; {% endunless %}{% endfor %}
            </p>
            {% endif %}
        </section>

        <section class="numbers-section">
            <h2 class="numbers-section-title">Genres</h2>
            <div class="numbers-share" role="img"
                 aria-label="Genre share of {{ total }} reviews: {% for g in genre_groups limit: 5 %}{{ g.name }} {{ g.size }}, {% endfor %}Other {{ genre_other }}.">
                {% for g in genre_groups limit: 5 %}
                <span class="numbers-share-seg" style="width: {{ g.size | times: 100.0 | divided_by: total }}%;"></span>
                {% endfor %}
                {% if genre_other > 0 %}
                <span class="numbers-share-seg numbers-share-seg--other" style="width: {{ genre_other | times: 100.0 | divided_by: total }}%;"></span>
                {% endif %}
            </div>
            <div class="numbers-legend">
                {% for g in genre_groups limit: 5 %}
                <span class="numbers-legend-item"><span class="numbers-legend-dot numbers-legend-dot--{{ forloop.index }}"></span>{{ g.name }}<strong>{{ g.size }}</strong></span>
                {% endfor %}
                {% if genre_other > 0 %}
                <span class="numbers-legend-item"><span class="numbers-legend-dot numbers-legend-dot--other"></span>Other<strong>{{ genre_other }}</strong></span>
                {% endif %}
            </div>
            <p class="numbers-rest"><strong>Also covered</strong>
                {% for g in genre_groups offset: 5 limit: 5 %}{{ g.name }} {{ g.size }}{% unless forloop.last %} &middot; {% endunless %}{% endfor %}
            </p>
        </section>

        <section class="numbers-section numbers-section--full numbers-compat" data-rig="all">
            <h2 class="numbers-section-title">Playability testing</h2>
            <p class="numbers-lead">Live totals from every Is It Playable? machine: the Custom PC Build, the Beelink GTR6 and the Xbox Series X/S sheet. A game tested on more than one machine counts once.</p>
            <div class="numbers-compat-stats" aria-hidden="true">
                <div class="numbers-compat-stat">
                    <span class="numbers-compat-num" id="numbers-tested-count">—</span>
                    <span class="numbers-compat-label">games tested</span>
                </div>
                <div class="numbers-compat-stat">
                    <span class="numbers-compat-num" id="numbers-backlog-count">—</span>
                    <span class="numbers-compat-label">still to be tested</span>
                </div>
                <div class="numbers-compat-stat">
                    <span class="numbers-compat-num" id="numbers-platform-count">—</span>
                    <span class="numbers-compat-label">platforms</span>
                </div>
            </div>
            <div class="numbers-bar-row">
                <span class="numbers-bar-label">Tested</span>
                <div class="numbers-bar-track"><div class="numbers-bar-fill" id="numbers-tested-fill" style="width: 0%;"></div></div>
                <span class="numbers-bar-count" id="numbers-tested-pct">—</span>
            </div>
            <span class="numbers-live" id="numbers-tested-text" aria-live="polite">Counting tested games…</span>
        </section>

    </div>

    <script src="/assets/js/tested-counter.js?v=6" defer></script>
    <script>
    (function () {
        function set(id, value) {
            var el = document.getElementById(id);
            if (el) el.textContent = value;
        }
        function render(d) {
            if (!d || (!(d.tested > 0) && !(d.backlog > 0))) return;
            var t = d.tested + d.backlog;
            var pct = t > 0 ? Math.round(d.tested / t * 100) : 0;
            var tested = Number(d.tested).toLocaleString('en-GB');
            var backlog = Number(d.backlog).toLocaleString('en-GB');
            set('numbers-tested-count', tested);
            set('numbers-backlog-count', backlog);
            set('numbers-platform-count', d.platforms.length);
            set('numbers-tested-pct', pct + '%');
            var fill = document.getElementById('numbers-tested-fill');
            if (fill) fill.style.width = pct + '%';
            set('numbers-tested-text', tested + ' games tested, ' + backlog + ' still to be tested, ' + d.platforms.length + ' platforms.');
        }
        document.addEventListener('compat-tested-count', function (e) { render(e.detail); });
        if (window.__compatTestedDetails) render(window.__compatTestedDetails);
    })();
    </script>

</div>
