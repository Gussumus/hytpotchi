package ru.hytpotchi.cosmetics;

import com.mojang.blaze3d.vertex.PoseStack;
import java.util.List;
import net.minecraft.client.Minecraft;
import net.minecraft.client.model.player.PlayerModel;
import net.minecraft.client.renderer.SubmitNodeCollector;
import net.minecraft.client.renderer.entity.layers.RenderLayer;
import net.minecraft.client.renderer.entity.state.AvatarRenderState;
import net.minecraft.client.renderer.rendertype.RenderTypes;
import net.minecraft.resources.Identifier;
import net.minecraft.world.entity.Entity;
import net.minecraft.world.entity.player.Player;

/**
 * Анимированный плащ Plus: широкий PNG (кадры в ряд, пропорция N×1),
 * мод листает кадры 8 раз в секунду поверх обычного плаща.
 *
 * Формат PNG: высота = 64/128/256/512 (как обычный плащ), ширина = высота × число кадров.
 * Кадры расположены горизонтально слева направо.
 */
public final class PlusCapeLayer extends RenderLayer<AvatarRenderState, PlayerModel> {
	private static final Identifier TEX_ID = Identifier.of("hytpotchi_cosmetics", "plus_cape_dynamic");
	/** Скорость анимации: кадров в секунду */
	private static final float FPS = 8.0f;

	public PlusCapeLayer(PlayerModel model) {
		super(model);
	}

	@Override
	public void submit(PoseStack poseStack, SubmitNodeCollector collector, int light, AvatarRenderState state,
			float yaw, float pitch) {
		if (state.isInvisible) return;
		Entity entity = Minecraft.getInstance().level.getEntity(state.id);
		if (!(entity instanceof Player player)) return;

		Cosmetics.PlusCapeInfo info = Cosmetics.animatedCapeFor(player.getGameProfile().name());
		if (info == null || info.frames < 2 || info.texture == null) return;

		int frame = (int) (System.currentTimeMillis() / (1000.0 / FPS) % info.frames);
		float u0 = (float) frame / info.frames;
		float u1 = (float) (frame + 1) / info.frames;

		poseStack.pushPose();
		PlayerModel model = this.getParentModel();
		model.root().translateAndRotate(poseStack);
		model.body.translateAndRotate(poseStack);
		// Та же точка опоры, что у стандартного плаща Minecraft
		poseStack.translate(0.0F, 0.0F, 0.125F);
		poseStack.rotateZ((float) Math.toRadians(180.0));
		poseStack.scale(1.0F / 16.0F, -1.0F / 16.0F, 1.0F / 16.0F);

		// Рисуем квад 10×16 — стандартный размер плаща в блоках Minecraft
		collector.submitCustomGeometry(poseStack, RenderTypes.entityCutout(TEX_ID), (ps, buf) -> {
			// Квад 10×16 — стандартный размер плаща
			buf.addVertex(ps, -5.5F,  0.0F, 0.05F).setUv(u0, 0.0F).setColor(0xFFFFFFFF).setLight(light).setNormal(0, 0, 1);
			buf.addVertex(ps,  5.5F,  0.0F, 0.05F).setUv(u1, 0.0F).setColor(0xFFFFFFFF).setLight(light).setNormal(0, 0, 1);
			buf.addVertex(ps,  5.5F, 16.0F, 0.05F).setUv(u1, 1.0F).setColor(0xFFFFFFFF).setLight(light).setNormal(0, 0, 1);
			buf.addVertex(ps, -5.5F, 16.0F, 0.05F).setUv(u0, 1.0F).setColor(0xFFFFFFFF).setLight(light).setNormal(0, 0, 1);
		});
		poseStack.popPose();
	}
}
