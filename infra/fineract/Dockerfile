FROM apache/fineract:1.12.0 AS upstream

FROM eclipse-temurin:21-jdk AS engine-build
COPY --from=upstream /app/ /fineract/
COPY CashierTransactionDataValidator.java /source/
COPY loan-adjustment-payment-detail.patch /source/
ADD --checksum=sha256:c0bf0fa6d1e3f9927f51f3e2a16972b230b4cfdc3e0a6412963d4d911082c885 https://raw.githubusercontent.com/apache/fineract/1.12.0/fineract-provider/src/main/java/org/apache/fineract/portfolio/loanaccount/service/adjustment/LoanAdjustmentServiceImpl.java /source/LoanAdjustmentServiceImpl.java
ADD --checksum=sha256:73b6b05b6a2d365b700bab08d30f94de9d336490bc0acce5b6181fef48cbf18e https://repo.maven.apache.org/maven2/org/projectlombok/lombok/1.18.36/lombok-1.18.36.jar /source/lombok.jar
# Compile against the exact released dependencies and replace only this
# validator in its original module. Keep the released runtime and entrypoint.
RUN set -eu; \
    branch="$(find /fineract/libs -name 'fineract-branch-*.jar')"; \
    test -f "$branch"; \
    class=org/apache/fineract/organisation/teller/data/CashierTransactionDataValidator.class; \
    jar tf "$branch" | grep -Fx "$class"; \
    javac --release 21 -cp '/fineract/classes:/fineract/resources:/fineract/libs/*' \
      -d /compiled /source/CashierTransactionDataValidator.java; \
    mkdir /cashier-module; \
    cp "$branch" /cashier-module/; \
    jar --update --file "/cashier-module/$(basename "$branch")" -C /compiled "$class"

# Keep payment-detail persistence inside the original maker-checker transaction.
RUN set -eu; \
    apt-get update; \
    apt-get install -y --no-install-recommends patch; \
    test -f /fineract/classes/org/apache/fineract/portfolio/loanaccount/service/adjustment/LoanAdjustmentServiceImpl.class; \
    patch --batch --fuzz=0 /source/LoanAdjustmentServiceImpl.java /source/loan-adjustment-payment-detail.patch; \
    javac --release 21 -parameters -processorpath /source/lombok.jar \
      -cp '/fineract/classes:/fineract/resources:/fineract/libs/*:/source/lombok.jar' \
      -d /adjustment-classes /source/LoanAdjustmentServiceImpl.java

FROM upstream
COPY --from=engine-build /cashier-module/ /app/libs/
COPY --from=engine-build /adjustment-classes/ /app/classes/
