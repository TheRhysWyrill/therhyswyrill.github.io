---
layout: default
title: "About"
permalink: /about/
position: 6
---

<div class="isolated-cinematic-card">
  <div class="billboard-overlay"></div>
  <div class="billboard-title-card">
    <h1>The Playability Report</h1>
	<p class="billboard-subtitle">Welcome to The Playability Report. This space serves as a living diary, technical archive, and gameplay portfolio tracking performance benchmarks, compatibility research, and in-depth game reviews.</p>
  </div>
</div>

---

<div class="about-archive-container" markdown="1">

## About Me

I'm Rhys Wyrill, and I go by TRW online. I live in York, England. I'm a variety streamer, an emulation tester and a hobbyist developer. I play games from every generation, from old classics to new releases, and I own almost every console.

I stream most evenings, UK time, with no fixed schedule, on Twitch and YouTube. My streams cover full playthroughs, first looks and backlog picks. Every game I finish goes into the archive, and I write a review for it when I can.

Away from the games I like to tinker. I built Crosscut, a small desktop tool for cutting long recordings without re-encoding. I keep a list of Proton video fixes and tinker with RetroArch. I also make small puzzle games for Android. When I'm not playing or building, I watch a lot of anime. You can find my code on [GitHub](https://github.com/TheRhysWyrill).

---

## The Content Ecosystem

Whether you’re here for live streams, hardware testing, or long-form critiques, this site is the ultimate archive for all my projects:

* **Is It Playable?** — A channel focused on testing game performance across emulation and compatibility layers (like Proton) on a high-end custom PC. Emulated games are judged on audio stutters, shader compilation, and lighting/texture bugs, while compatibility layers are evaluated on graphical stability and required Protontricks tweaks where necessary.

* **The Gaming Archive** — A preservation project showcasing what gaming has to offer from indie gems to old classics, spanning a variety of genres and a multitude of systems.

* **Twitch & Live Content** — Where I host live streams, comprehensive playthroughs and a slightly better than average skillset under the TRW handle.

* **Written Reviews** — In-depth critiques reviews of individual games on my quest to conquer the backlog.

---

## The Gaming Bench

To keep data transparent across my compatibility sheets and reviews, all testing is done on the following system:

| Component | Specification |
| :--- | :--- |
| **OS** | SteamOS / Linux |
| **CPU** | AMD Ryzen 9 7950X |
| **GPU** | AMD Radeon RX 7800 XT |
| **RAM** | Corsair Vengeance DDR5 6000MT/s CL36 RAM |
| **Purpose** | Emulation testing and the system used for PC playthroughs. |

---
<div class="about-milestones" role="list" aria-label="Archive milestones">
    {% assign milestone_reviews = site.pages | where: "layout", "review" %}
    {% assign milestone_rec = milestone_reviews | where: "verdict", "recommended" | size %}
    {% assign earliest = milestone_reviews | sort: "date" | first %}
    {% assign now_s = site.time | date: "%s" | plus: 0 %}
    {% assign earliest_s = earliest.date | date: "%s" | plus: 0 %}
    {% assign days_running = now_s | minus: earliest_s | divided_by: 86400 %}
    {% assign total_words = 0 %}
    {% for r in milestone_reviews %}{% assign r_wc = r.content | strip_html | number_of_words %}{% assign total_words = total_words | plus: r_wc %}{% endfor %}
    <div class="milestone-card" role="listitem">
        <span class="milestone-num">{{ milestone_reviews.size }}</span>
        <span class="milestone-label">games reviewed</span>
    </div>
    <div class="milestone-card" role="listitem">
        <span class="milestone-num">{{ days_running }}</span>
        <span class="milestone-label">days running</span>
    </div>
    <div class="milestone-card" role="listitem">
        <span class="milestone-num">{{ total_words }}</span>
        <span class="milestone-label">words written</span>
    </div>
    <div class="milestone-card" role="listitem">
        <span class="milestone-num">{{ milestone_rec | times: 100 | divided_by: milestone_reviews.size }}%</span>
        <span class="milestone-label">recommended</span>
    </div>
    <div class="milestone-card" role="listitem">
        <span class="milestone-num">{{ milestone_reviews | map: "genre" | uniq | size }}</span>
        <span class="milestone-label">genres explored</span>
    </div>
</div>

{% comment %}
  Raw <h2>, not `## Connect`: this sits inside a markdown="1" div, and a
  nested HTML block leaves kramdown treating the heading as literal text.
{% endcomment %}
<h2 class="about-connect-title">Connect</h2>

</div>

<div class="about-fluid-row" style="width: 95vw !important; max-width: 1600px !important; margin: 0 auto; text-align: center;">
    <p style="color: #a0aec0; font-size: 16px; line-height: 1.7; width: 100%; text-align: center; margin: -20px auto 30px auto; padding: 0 20px; box-sizing: border-box;">
        The archive is always expanding. If you want to check out the live content, read the source repositories, or get in touch, you can find me across these nodes:
    </p>

    <div class="connect-grid">
        <a href="https://twitch.tv/therhyswyrill" target="_blank" class="connect-node node-twitch">
            <span class="node-icon">🎮</span>
            <span class="node-text">Twitch</span>
        </a>
        <a href="https://www.youtube.com/channel/UCKK7ydtKLQjnD9k5jal4XuQ/" target="_blank" class="connect-node node-youtube-trw">
            <span class="node-icon">📺</span>
            <span class="node-text">TRW - YouTube</span>
        </a>
        <a href="https://www.youtube.com/channel/UCKBIk4jH8Ow8BRcGwVKVMIA/" target="_blank" class="connect-node node-youtube-iip">
            <span class="node-icon">📊</span>
            <span class="node-text">Is It Playable?</span>
        </a>
        <a href="https://www.youtube.com/channel/UCgVbOWuIhwWNpvHJ5AbIA2w/" target="_blank" class="connect-node node-youtube-tga">
            <span class="node-icon">📦</span>
            <span class="node-text">The Gaming Archive</span>
        </a>
        <a href="https://ko-fi.com/trw95" target="_blank" class="connect-node node-kofi">
            <span class="node-icon">☕</span>
            <span class="node-text">Support via Ko-fi</span>
        </a>
    </div>
</div>