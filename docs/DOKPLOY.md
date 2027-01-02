# Axilune Kloud next to Dokploy

The connector runs on a server where Dokploy is installed, in Docker Swarm mode or not. It adds
its own containers and leaves those of Dokploy alone. Dokploy's Traefik keeps ports 80 and 443
until you add the first domain in Kloud and stop Traefik yourself.

This was tried with Dokploy 0.32.3 and Docker 28.5, including a restart after Swarm was gone.

## Connect the server

1. In Dokploy, open the settings of the server and turn off **Daily Docker Cleanup**. Every night
   it deletes stopped containers, unused networks and unused images, also those of Kloud. The data
   stays, but a database that was stopped in Kloud cannot start again without its container. Do not
   use the cleanup buttons of Dokploy either, above all not the one for volumes.
2. In Kloud, open **Servers > Connect a server** and follow [Add a server](ADD_SERVER.md). Ports 80
   and 443 being in use is fine for now.
3. To see the containers of Dokploy in Kloud, open the server and turn on
   **Show containers Kloud did not deploy** in its settings.

What Kloud shows:

- Containers of Swarm have names such as `shop-web.1.x7k…`. They have no Start, Stop or Restart,
  because Swarm replaces a stopped one at once. Stop those apps in Dokploy.
- The storage of an app that is stopped in Dokploy counts as used, so Kloud does not offer to
  delete it.

Do not add apps of Kloud to `dokploy-network`. It disappears together with Swarm, and a container
in it cannot start again.

## Move the domains

Domains that you add in Kloud wait with the message that ports 80 or 443 are occupied. To switch,
stop Traefik on the server as root. All domains that still run through Dokploy go offline.

```sh
systemctl disable --now dokploy-traefik.timer dokploy-traefik.service 2>/dev/null
docker update --restart=no dokploy-traefik
docker stop dokploy-traefik
```

The NGINX of Kloud starts within a few seconds and gets certificates. To go back, remove the
domains in Kloud, run `docker rm -f kloud-nginx` and start Traefik again:

```sh
docker update --restart=always dokploy-traefik
docker start dokploy-traefik
systemctl enable --now dokploy-traefik.timer
```

Older installations run Traefik as a Swarm service. If `docker service ls` lists
`dokploy-traefik`, use `docker service scale dokploy-traefik=0`, and `=1` to go back.

## Remove Dokploy

Only when everything works in Kloud, and after you have a backup of every database and volume
somewhere else.

1. Delete the Compose apps in Dokploy, without their volumes. They are ordinary containers, which
   stay when Swarm ends.
2. Remove the services and Swarm. This stops every app that is still in Dokploy, and deletes the
   secrets and networks of Swarm. Volumes stay.

   ```sh
   docker service ls
   docker service rm $(docker service ls -q)
   docker rm -f dokploy-traefik
   docker swarm leave --force
   ```

3. Check that your apps in Kloud still work.
4. Much later, delete what is left: the old volumes one by one under **Storage** in Kloud, and the
   folder `/etc/dokploy`, which also holds files of apps.

The uninstall guide of Dokploy ends with `prune` commands. Skip them here: they delete everything
that does not run at that moment, including stopped apps and storage of Kloud.
