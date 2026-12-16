"""Wind-anisotropic Gaussian-process (ordinary) kriging of log-residuals.

One model gives both the estimate and its uncertainty. The same posterior covariance
powers the sensor planner (optimizer.py). Hyperparameters are chosen by maximum
marginal likelihood pooled over recent hours: nothing is hand-tuned.
"""
import itertools

import numpy as np

CALM_MS = 1.0  # below this wind speed the kernel is isotropic


def wind_unit(direction_from_deg, speed):
    """Meteorological 'from' direction -> unit transport vector (east, north); None when calm."""
    if speed is None or direction_from_deg is None or speed < CALM_MS:
        return None
    th = np.radians(direction_from_deg + 180.0)
    return np.array([np.sin(th), np.cos(th)])


class GPModel:
    ELLS = (2.0, 3.0, 5.0, 8.0, 12.0, 20.0)   # km, across-wind length scale
    ANISO = (1.0, 1.5, 2.5)                   # along-wind stretch factor
    ETAS = (0.02, 0.1, 0.25, 0.5)             # nugget / signal variance ratio

    def __init__(self, ell=5.0, aniso=1.0, eta=0.1, sigma2=0.05):
        self.ell, self.aniso, self.eta, self.sigma2 = ell, aniso, eta, sigma2
        self.fit_log = []

    # ---------------------------------------------------------- kernel
    def corr(self, A, B, wind=None, ell=None, aniso=None):
        ell = self.ell if ell is None else ell
        aniso = self.aniso if aniso is None else aniso
        D = A[:, None, :] - B[None, :, :]
        if wind is not None and aniso != 1.0:
            u = D @ wind
            v = D @ np.array([-wind[1], wind[0]])
            d = np.sqrt((u / (ell * aniso)) ** 2 + (v / ell) ** 2)
        else:
            d = np.sqrt((D ** 2).sum(-1)) / ell
        s = np.sqrt(3.0) * d
        return (1.0 + s) * np.exp(-s)  # Matern 3/2

    # ---------------------------------------------------------- fitting
    def fit(self, slices):
        """slices: list of (xy[n,2], r[n], wind|None). Pooled concentrated log-likelihood."""
        best = None
        for ell, an, eta in itertools.product(self.ELLS, self.ANISO, self.ETAS):
            q_tot, n_tot, logdet = 0.0, 0, 0.0
            ok = True
            for xy, r, wind in slices:
                n = len(r)
                if n < 3:
                    continue
                R = self.corr(xy, xy, wind, ell, an) + eta * np.eye(n)
                try:
                    L = np.linalg.cholesky(R)
                except np.linalg.LinAlgError:
                    ok = False
                    break
                one = np.ones(n)
                Ri1 = np.linalg.solve(R, one)
                m = Ri1 @ r / (Ri1 @ one)
                z = np.linalg.solve(L, r - m)
                q_tot += z @ z
                n_tot += n - 1
                logdet += 2 * np.log(np.diag(L)).sum()
            if not ok or n_tot == 0:
                continue
            s2 = q_tot / n_tot
            ll = -0.5 * n_tot * np.log(s2) - 0.5 * logdet
            self.fit_log.append({"ell_km": ell, "aniso": an, "eta": eta, "loglik": round(float(ll), 3)})
            if best is None or ll > best[0]:
                best = (ll, ell, an, eta, s2)
        if best:
            _, self.ell, self.aniso, self.eta, self.sigma2 = best
            self.loglik = best[0]
        return self

    def params(self):
        return {"kernel": "Matern 3/2, wind-anisotropic", "length_scale_km": self.ell,
                "along_wind_stretch": self.aniso, "nugget_ratio": self.eta,
                "signal_variance_log": round(float(self.sigma2), 5),
                "selected_by": "max pooled marginal likelihood over %d candidates" % len(self.fit_log)}

    # ---------------------------------------------------------- prediction
    def predict(self, xy_obs, r, wind, xy_new, full_cov=False):
        """Return (mean, var[, cov]) of latent log-residual at xy_new (ordinary kriging)."""
        n = len(r)
        R = self.corr(xy_obs, xy_obs, wind) + self.eta * np.eye(n)
        k = self.corr(xy_new, xy_obs, wind)          # (m, n)
        Ri = np.linalg.inv(R)
        one = np.ones(n)
        Ri1 = Ri @ one
        denom = one @ Ri1
        m = Ri1 @ r / denom
        w = k @ Ri                                    # (m, n)
        mean = m + w @ (r - m)
        u = 1.0 - w @ one                             # mean-estimation correction
        var = self.sigma2 * (1.0 - np.einsum("ij,ij->i", w, k) + u ** 2 / denom)
        var = np.maximum(var, 1e-6)
        if not full_cov:
            return mean, var
        Kcc = self.corr(xy_new, xy_new, wind)
        cov = self.sigma2 * (Kcc - w @ k.T + np.outer(u, u) / denom)
        return mean, var, cov


def idw(xy_obs, vals, xy_new, p=2.0, eps=0.3):
    d = np.hypot(xy_new[:, None, 0] - xy_obs[None, :, 0], xy_new[:, None, 1] - xy_obs[None, :, 1])
    w = 1.0 / (d + eps) ** p
    return (w * vals[None, :]).sum(1) / w.sum(1)
