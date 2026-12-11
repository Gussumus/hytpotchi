package ru.hytpotchi.cosmetics;

import com.mojang.blaze3d.platform.NativeImage;
import java.util.ArrayList;
import java.util.List;
import java.util.regex.Pattern;
import net.minecraft.client.Minecraft;
import net.minecraft.client.renderer.texture.DynamicTexture;
import net.minecraft.resources.Identifier;
import org.jspecify.annotations.Nullable;

/**
 * Анимированный плащ Plus (ROADMAP 26). PNG с сервера (/textures/<хеш>) — кадры обычного плаща
 * (64×32 … 512×256) друг под другом сверху вниз, как анимированные текстуры Minecraft. Каждый
 * кадр — своя текстура; рендер просто берёт нужную по времени, ничего не перезаливая.
 * Плащ у всех подписчиков один (его задаёт админка), поэтому держим в памяти только один.
 */
final class AnimatedCape {
	/** Хеш текстуры на сервере (SHA-256) */
	static final Pattern HASH = Pattern.compile("[0-9a-f]{64}");
	/** Кадров в секунду */
	private static final int FPS = 8;
	/** Как в проверке сервера (validAnimatedCape в plus.ts) */
	private static final int MAX_BYTES = 512 * 1024;
	private static final int MAX_FRAMES = 64;
	/** Не скачался — следующая попытка не раньше чем через минуту */
	private static final long RETRY_MS = 60_000L;

	private record Loaded(String hash, List<Identifier> frames) {}

	private static volatile @Nullable Loaded loaded;
	private static volatile @Nullable String loading;
	private static volatile @Nullable String failed;
	private static volatile long failedAt;

	private AnimatedCape() {}

	/** Текстура нынешнего кадра; null — ещё качается или не вышло (тогда виден обычный плащ) */
	static @Nullable Identifier frame(String hash) {
		Loaded l = loaded;
		if (l != null && l.hash().equals(hash)) {
			return l.frames().get((int) (System.currentTimeMillis() * FPS / 1000L % l.frames().size()));
		}
		start(hash);
		return null;
	}

	private static void start(String hash) {
		if (hash.equals(loading)) {
			return;
		}
		if (hash.equals(failed) && System.currentTimeMillis() - failedAt < RETRY_MS) {
			return;
		}
		loading = hash;
		Cosmetics.POOL.execute(() -> download(hash));
	}

	private static void download(String hash) {
		List<NativeImage> frames = new ArrayList<>();
		try (NativeImage full = NativeImage.read(Cosmetics.get("/textures/" + hash, MAX_BYTES))) {
			int w = full.getWidth();
			int frameH = w / 2;
			if ((w != 64 && w != 128 && w != 256 && w != 512) || full.getHeight() % frameH != 0) {
				throw new IllegalArgumentException("размер " + w + "×" + full.getHeight());
			}
			int count = full.getHeight() / frameH;
			if (count < 2 || count > MAX_FRAMES) {
				throw new IllegalArgumentException("кадров " + count);
			}
			for (int i = 0; i < count; i++) {
				NativeImage frame = new NativeImage(w, frameH, false);
				frames.add(frame);
				full.copyRect(frame, 0, i * frameH, 0, 0, w, frameH, false, false);
			}
		} catch (Exception e) {
			frames.forEach(NativeImage::close);
			Cosmetics.LOG.warn("Анимированный плащ Plus не загружен: {} — попробую через минуту", e.toString());
			failed = hash;
			failedAt = System.currentTimeMillis();
			loading = null;
			return;
		}
		// Текстуры регистрируются только в главном потоке игры
		Minecraft.getInstance().execute(() -> {
			var textures = Minecraft.getInstance().getTextureManager();
			List<Identifier> ids = new ArrayList<>();
			for (int i = 0; i < frames.size(); i++) {
				Identifier id = Identifier.fromNamespaceAndPath("hytpotchi_cosmetics", "plus_cape/" + hash.substring(0, 16) + "/" + i);
				textures.register(id, new DynamicTexture(() -> "Hytpotchi Plus cape " + id, frames.get(i)));
				ids.add(id);
			}
			Loaded old = loaded;
			loaded = new Loaded(hash, List.copyOf(ids));
			loading = null;
			// Админ сменил плащ — старые кадры больше не нужны
			if (old != null && !old.hash().equals(hash)) {
				old.frames().forEach(textures::release);
			}
			Cosmetics.LOG.info("Анимированный плащ Plus загружен: {} кадров", ids.size());
		});
	}
}
