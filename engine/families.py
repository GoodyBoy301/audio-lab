"""Memory-bounded, single-window inference for the pinned DeFormer-S release."""

import torch
from torch.nn import functional as F


def load(checkpoint):
    from deformer import load_model

    torch.set_num_threads(min(4, torch.get_num_threads()))
    model = load_model(checkpoint)
    if torch.cuda.is_available():
        model.to("cuda")
    elif torch.backends.mps.is_available():
        model.half().to("mps")
    return model


@torch.inference_mode()
def window(model, wave, requested):
    """Tile independent attention batches and read out one slot at a time.

    The full decoder expands all 12 skip connections together. On an 8 GB
    machine that can exhaust swap even for a single four-second window.
    """
    cfg = model.cfg
    device = next(model.parameters())
    spec = model._stft(F.pad(wave[None], (0, cfg.stft_padding())))
    latent, levels = model._encode(spec.to(device))
    core = model.bottleneck
    _, _, freq, time = latent.shape
    k = core.n_slots
    h = (
        core.expand(latent.permute(0, 2, 3, 1))
        .view(freq, time, k, -1)
        .permute(2, 0, 1, 3)
    )
    h.add_(core.embed)
    for block in core.blocks:
        # Each slice still includes all instruments and the full attended axis.
        for part in h.split(2, dim=1):
            batch = part.transpose(0, 1).flatten(1, 2)
            part.copy_(
                block.time_attn(batch).view_as(part.transpose(0, 1)).transpose(0, 1)
            )
        for part in h.split(2, dim=2):
            batch = part.permute(2, 0, 1, 3).flatten(1, 2)
            attended = block.freq_attn(batch)
            part.copy_(
                block.mlp(attended)
                .view_as(part.permute(2, 0, 1, 3))
                .permute(1, 2, 0, 3)
            )
    result = {}
    for i, name in enumerate(cfg.sources):
        if name not in requested:
            continue
        x = (core.contract(h[i]) * core.affine_scale[i] + core.affine_shift[i]).permute(
            2, 0, 1
        )[None]
        for fusion, up, (skip, sizes, before) in zip(
            model.fusions, model.upsamplers, reversed(levels)
        ):
            x = torch.cat(
                [fusion(a, b) for a, b in zip(x.split(16, 2), skip.split(16, 2))], dim=2
            )
            if hasattr(up, "slots"):
                up = up.slots[i]
            x = up(x, sizes, before)
        result[name] = model._istft(x.float().cpu(), 1)[
            0, 0, :, : wave.shape[-1]
        ].numpy()
    return result
