package com.dreader;

import org.springframework.boot.SpringApplication;
import org.springframework.boot.autoconfigure.SpringBootApplication;
import org.springframework.boot.context.event.ApplicationReadyEvent;
import org.springframework.context.event.EventListener;
import org.springframework.scheduling.annotation.EnableScheduling;

import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.nio.file.Files;
import java.nio.file.Path;
import java.time.Duration;
import java.util.ArrayList;
import java.util.List;

@SpringBootApplication
@EnableScheduling
public class DreaderApplication {

	private static final String APP_URL = "http://localhost:8080";
	private static final String HEALTH_URL = "http://127.0.0.1:8080/api/health";

	static {
		System.setProperty("java.net.preferIPv4Stack", "true");
		System.setProperty("java.net.preferIPv6Addresses", "false");
	}

	public static void main(String[] args) {
		if (isDesktopMode() && isServerAlreadyRunning(HEALTH_URL)) {
			if (!isBrowserDisabled()) {
				openAppWindow(APP_URL);
			}
			return;
		}
		SpringApplication.run(DreaderApplication.class, args);
	}

	@EventListener(ApplicationReadyEvent.class)
	public void onApplicationReady() {
		if (!isDesktopMode() || isBrowserDisabled()) {
			return;
		}
		Thread launcher = new Thread(() -> openAppWindow(APP_URL), "dreader-browser-launcher");
		launcher.setDaemon(true);
		launcher.start();
	}

	private static boolean isDesktopMode() {
		return Boolean.parseBoolean(System.getProperty("dreader.desktop", "false"));
	}

	private static boolean isBrowserDisabled() {
		String val = System.getenv("DREADER_NO_BROWSER");
		return "1".equals(val) || "true".equalsIgnoreCase(val);
	}

	private static boolean isServerAlreadyRunning(String healthUrl) {
		try {
			HttpClient client = HttpClient.newBuilder()
					.connectTimeout(Duration.ofMillis(800))
					.build();
			HttpRequest req = HttpRequest.newBuilder()
					.uri(URI.create(healthUrl))
					.timeout(Duration.ofMillis(800))
					.GET()
					.build();
			HttpResponse<Void> resp = client.send(req, HttpResponse.BodyHandlers.discarding());
			return resp.statusCode() == 200;
		} catch (Exception e) {
			return false;
		}
	}

	private static void openAppWindow(String url) {
		List<String> candidates = new ArrayList<>();
		String pf86 = System.getenv("ProgramFiles(x86)");
		String pf = System.getenv("ProgramFiles");
		String localAppData = System.getenv("LocalAppData");

		// Ưu tiên Microsoft Edge (App Mode)
		if (pf86 != null) candidates.add(pf86 + "\\Microsoft\\Edge\\Application\\msedge.exe");
		if (pf != null) candidates.add(pf + "\\Microsoft\\Edge\\Application\\msedge.exe");

		// Sau đó Google Chrome (App Mode)
		if (pf != null) candidates.add(pf + "\\Google\\Chrome\\Application\\chrome.exe");
		if (pf86 != null) candidates.add(pf86 + "\\Google\\Chrome\\Application\\chrome.exe");
		if (localAppData != null) candidates.add(localAppData + "\\Google\\Chrome\\Application\\chrome.exe");

		for (String exe : candidates) {
			try {
				if (Files.isRegularFile(Path.of(exe))) {
					new ProcessBuilder(exe, "--app=" + url).start();
					return;
				}
			} catch (Exception ignored) {
			}
		}

		// Dự phòng: mở bằng trình duyệt mặc định
		try {
			new ProcessBuilder("cmd", "/c", "start", "", url).start();
		} catch (Exception ignored) {
		}
	}

}
